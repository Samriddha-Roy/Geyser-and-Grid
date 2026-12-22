import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handler as gridOpsHandler } from "../src/handlers/gridOps";

function makeEvent(
  method: string,
  path: string,
  options: {
    body?: unknown;
    pathParameters?: Record<string, string>;
    queryStringParameters?: Record<string, string>;
  } = {}
): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: "",
    headers: { "content-type": "application/json" },
    pathParameters: options.pathParameters,
    queryStringParameters: options.queryStringParameters,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    isBase64Encoded: false,
    requestContext: {
      accountId: "123456789012",
      apiId: "test-api",
      domainName: "localhost",
      domainPrefix: "localhost",
      http: {
        method,
        path,
        protocol: "HTTP/1.1",
        sourceIp: "127.0.0.1",
        userAgent: "vitest",
      },
      requestId: "req-grid-ops",
      routeKey: `${method} ${path}`,
      stage: "$default",
      time: "2026-12-22T00:00:00Z",
      timeEpoch: 0,
    },
  };
}

describe("gridOps handler", () => {
  beforeEach(() => {
    process.env.TABLE_NAME = "GeyserGridTable";
    process.env.APP_TIMEZONE = "Asia/Kolkata";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /wings seeds default wing-a and wing-b when table has no configs", async () => {
    const putItems: Record<string, unknown>[] = [];
    vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
      async (command) => {
        if (command instanceof ScanCommand) {
          return { Items: [] } as never;
        }
        if (command instanceof PutCommand) {
          putItems.push(command.input.Item as Record<string, unknown>);
          return {} as never;
        }
        throw new Error("Unexpected command");
      }
    );

    const res = await gridOpsHandler(makeEvent("GET", "/wings"));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body ?? "{}");
    expect(body.wings).toHaveLength(2);
    expect(body.wings[0].wingId).toBe("wing-a");
    expect(body.wings[1].wingId).toBe("wing-b");
    expect(putItems).toHaveLength(2);
  });

  it("POST /waitlist stores WAITLIST#<wingId>#<timeSlot> item compatible with skipSlot", async () => {
    const putItems: Record<string, unknown>[] = [];
    vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
      async (command) => {
        if (command instanceof PutCommand) {
          putItems.push(command.input.Item as Record<string, unknown>);
          return {} as never;
        }
        throw new Error("Unexpected command");
      }
    );

    const res = await gridOpsHandler(
      makeEvent("POST", "/waitlist", {
        body: {
          studentName: "Rohan Verma",
          wingId: "wing-a",
          timeSlot: "07:00-07:15",
          applianceType: "GEYSER",
          watts: 2000,
        },
      })
    );

    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body ?? "{}");
    expect(body.entry.status).toBe("WAITING");
    expect(putItems[0].PK).toBe("WAITLIST#wing-a#07:00-07:15");
    expect(putItems[0].entityType).toBe("WAITLIST");
  });

  it("PATCH /bookings/{bookingId} marks booking COMPLETED and releases slot wattage", async () => {
    const updates: UpdateCommand[] = [];
    vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
      async (command) => {
        if (command instanceof GetCommand) {
          return {
            Item: {
              PK: "BOOKING#bkg-101",
              SK: "METADATA",
              bookingId: "bkg-101",
              studentName: "Aarav Sharma",
              wingId: "wing-a",
              slotDate: "2026-12-22",
              timeSlot: "07:00-07:15",
              applianceType: "GEYSER",
              watts: 2000,
              status: "BOOKED",
            },
          } as never;
        }
        if (command instanceof UpdateCommand) {
          updates.push(command);
          return {
            Attributes: {
              bookingId: "bkg-101",
              studentName: "Aarav Sharma",
              wingId: "wing-a",
              slotDate: "2026-12-22",
              timeSlot: "07:00-07:15",
              applianceType: "GEYSER",
              watts: 2000,
              status: "COMPLETED",
            },
          } as never;
        }
        throw new Error("Unexpected command");
      }
    );

    const res = await gridOpsHandler(
      makeEvent("PATCH", "/bookings/bkg-101", {
        pathParameters: { bookingId: "bkg-101" },
        body: { status: "COMPLETED" },
      })
    );

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body ?? "{}");
    expect(body.booking.status).toBe("COMPLETED");
    expect(updates).toHaveLength(2);
    expect(updates[1].input.Key).toEqual({
      PK: "WING#wing-a",
      SK: "SLOT#2026-12-22#07:00-07:15",
    });
  });

  it("POST /reset clears SLOT_USAGE, BOOKING, and WAITLIST items and restores default wings", async () => {
    const batches: BatchWriteCommand[] = [];
    vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
      async (command) => {
        if (command instanceof ScanCommand) {
          return {
            Items: [
              { PK: "WING#wing-a", SK: "CONFIG", entityType: "WING_CONFIG" },
              {
                PK: "WING#wing-a",
                SK: "SLOT#2026-12-22#07:00-07:15",
                entityType: "SLOT_USAGE",
              },
              { PK: "BOOKING#bkg-1", SK: "METADATA", entityType: "BOOKING" },
            ],
          } as never;
        }
        if (command instanceof BatchWriteCommand) {
          batches.push(command);
          return {} as never;
        }
        if (command instanceof PutCommand) {
          return {} as never;
        }
        throw new Error("Unexpected command");
      }
    );

    const res = await gridOpsHandler(makeEvent("POST", "/reset"));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body ?? "{}");
    expect(body.status).toBe("reset");
    expect(body.deletedCount).toBe(2);
    expect(body.wings).toHaveLength(2);
    expect(batches).toHaveLength(1);
  });

  it("GET /bookings rejects malformed date query params with 400 VALIDATION_ERROR", async () => {
    const res = await gridOpsHandler(
      makeEvent("GET", "/bookings", {
        queryStringParameters: { date: "22-12-2026" },
      })
    );
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body ?? "{}");
    expect(body.code).toBe("VALIDATION_ERROR");
  });

  it("returns structured 500 INTERNAL_ERROR when DynamoDB fails unexpectedly", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockRejectedValueOnce(
      new Error("DynamoDB unavailable")
    );

    const res = await gridOpsHandler(makeEvent("GET", "/wings"));
    expect(res.statusCode).toBe(500);
    const body = JSON.parse(res.body ?? "{}");
    expect(body).toEqual({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    });
  });
});
