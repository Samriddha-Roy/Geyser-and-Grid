import {
  CreateScheduleCommand,
  SchedulerClient,
} from "@aws-sdk/client-scheduler";
import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handler as bookSlotHandler } from "../src/handlers/bookSlot";
import { handler as skipSlotHandler } from "../src/handlers/skipSlot";
import { handler as wingHandler } from "../src/handlers/wing";

function makeEvent(
  method: string,
  options: {
    body?: unknown;
    pathParameters?: Record<string, string>;
    queryStringParameters?: Record<string, string>;
  } = {}
): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: `${method} /`,
    rawPath: "/",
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
        path: "/",
        protocol: "HTTP/1.1",
        sourceIp: "127.0.0.1",
        userAgent: "vitest",
      },
      requestId: "req-test",
      routeKey: `${method} /`,
      stage: "$default",
      time: "2026-12-22T00:00:00Z",
      timeEpoch: 0,
    },
  };
}

function conditionalCheckError(): Error {
  const err = new Error("The conditional request failed");
  err.name = "ConditionalCheckFailedException";
  return err;
}

describe("AWS SDK v3 single-table slot handlers", () => {
  beforeEach(() => {
    process.env.TABLE_NAME = "GeyserGridTable";
    process.env.SLOT_ALERTS_TOPIC_ARN =
      "arn:aws:sns:ap-south-1:123456789012:SlotAlertsTopic";
    process.env.SCHEDULER_TARGET_ARN =
      "arn:aws:sns:ap-south-1:123456789012:SlotAlertsTopic";
    process.env.SCHEDULER_ROLE_ARN =
      "arn:aws:iam::123456789012:role/SlotSchedulerRole";
    process.env.APP_TIMEZONE = "Asia/Kolkata";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("wing handler (GET /wing/{wingId} & PUT /warden/config)", () => {
    it("returns 400 when wingId is missing", async () => {
      const res = await wingHandler(makeEvent("GET"));
      expect(res.statusCode).toBe(400);
    });

    it("returns 404 when wing is not found", async () => {
      vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockResolvedValueOnce(
        {} as never
      );

      const res = await wingHandler(
        makeEvent("GET", { pathParameters: { wingId: "wing-missing" } })
      );
      expect(res.statusCode).toBe(404);
    });

    it("returns wing maxWatts and all slots for today using single-table PK/SK", async () => {
      const sentCommands: unknown[] = [];
      const ddbSpy = vi
        .spyOn(DynamoDBDocumentClient.prototype, "send")
        .mockImplementation(async (command) => {
          sentCommands.push(command);
          if (command instanceof GetCommand) {
            expect(command.input.TableName).toBe("GeyserGridTable");
            expect(command.input.Key).toEqual({
              PK: "WING#wing-a",
              SK: "CONFIG",
            });
            return {
              Item: {
                PK: "WING#wing-a",
                SK: "CONFIG",
                wingId: "wing-a",
                maxWatts: 6000,
                slotDurationMinutes: 15,
              },
            } as never;
          }
          if (command instanceof QueryCommand) {
            expect(command.input.TableName).toBe("GeyserGridTable");
            expect(command.input.ExpressionAttributeValues).toEqual({
              ":pk": "WING#wing-a",
              ":skPrefix": "SLOT#2026-12-22#",
            });
            return {
              Items: [
                {
                  PK: "WING#wing-a",
                  SK: "SLOT#2026-12-22#07:00-07:15",
                  wingId: "wing-a",
                  slotDate: "2026-12-22",
                  timeSlot: "07:00-07:15",
                  activeWatts: 3500,
                  bookingCount: 2,
                },
              ],
            } as never;
          }
          throw new Error("Unexpected command");
        });

      const res = await wingHandler(
        makeEvent("GET", {
          pathParameters: { wingId: "wing-a" },
          queryStringParameters: { date: "2026-12-22" },
        })
      );

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body ?? "{}");
      expect(body.wingId).toBe("wing-a");
      expect(body.maxWatts).toBe(6000);
      expect(body.date).toBe("2026-12-22");
      expect(body.slots).toHaveLength(10);

      const slot0700 = body.slots.find(
        (s: { timeSlot: string }) => s.timeSlot === "07:00-07:15"
      );
      expect(slot0700).toEqual({
        timeSlot: "07:00-07:15",
        activeWatts: 3500,
        bookingCount: 2,
        availableWatts: 2500,
      });

      const slot0630 = body.slots.find(
        (s: { timeSlot: string }) => s.timeSlot === "06:30-06:45"
      );
      expect(slot0630).toEqual({
        timeSlot: "06:30-06:45",
        activeWatts: 0,
        bookingCount: 0,
        availableWatts: 6000,
      });

      expect(ddbSpy).toHaveBeenCalledTimes(2);
    });

    it("PUT /warden/config validates and saves wing config under PK=WING#<wingId>, SK=CONFIG", async () => {
      const putCommands: PutCommand[] = [];
      vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
        async (command) => {
          if (command instanceof PutCommand) {
            putCommands.push(command);
            return {} as never;
          }
          throw new Error("Unexpected command");
        }
      );

      const res = await wingHandler(
        makeEvent("PUT", {
          body: {
            wingId: "wing-c",
            maxWatts: 7500,
            slotDurationMinutes: 20,
          },
        })
      );

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body ?? "{}");
      expect(body.wing).toEqual({
        wingId: "wing-c",
        maxWatts: 7500,
        slotDurationMinutes: 20,
      });
      expect(putCommands).toHaveLength(1);
      expect(putCommands[0].input.TableName).toBe("GeyserGridTable");
      expect(putCommands[0].input.Item).toMatchObject({
        PK: "WING#wing-c",
        SK: "CONFIG",
        wingId: "wing-c",
        maxWatts: 7500,
        slotDurationMinutes: 20,
      });
    });
  });

  describe("bookSlot (POST /book)", () => {
    it("rejects invalid payloads with Zod 400 error", async () => {
      const res = await bookSlotHandler(
        makeEvent("POST", {
          body: {
            studentName: "",
            wingId: "wing-a",
            timeSlot: "invalid-slot",
            applianceType: "GEYSER",
            watts: -100,
          },
        })
      );
      expect(res.statusCode).toBe(400);
    });

    it("atomically reserves slot, writes booking, and creates start/end EventBridge Scheduler jobs", async () => {
      const commands: unknown[] = [];
      vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
        async (command) => {
          commands.push(command);
          if (command instanceof GetCommand) {
            expect(command.input.Key).toEqual({
              PK: "WING#wing-a",
              SK: "CONFIG",
            });
            return {
              Item: {
                PK: "WING#wing-a",
                SK: "CONFIG",
                wingId: "wing-a",
                maxWatts: 6000,
                slotDurationMinutes: 15,
              },
            } as never;
          }
          if (command instanceof UpdateCommand) {
            expect(command.input.Key).toEqual({
              PK: "WING#wing-a",
              SK: "SLOT#2099-01-01#07:00-07:15",
            });
            return {
              Attributes: {
                PK: "WING#wing-a",
                SK: "SLOT#2099-01-01#07:00-07:15",
                wingId: "wing-a",
                slotDate: "2099-01-01",
                timeSlot: "07:00-07:15",
                activeWatts: 2000,
                bookingCount: 1,
              },
            } as never;
          }
          if (command instanceof PutCommand) {
            expect(command.input.TableName).toBe("GeyserGridTable");
            expect(command.input.Item?.PK).toMatch(/^BOOKING#bkg-/);
            expect(command.input.Item?.SK).toBe("METADATA");
            return {} as never;
          }
          throw new Error("Unexpected DynamoDB command");
        }
      );

      const schedulerCalls: CreateScheduleCommand[] = [];
      vi.spyOn(SchedulerClient.prototype, "send").mockImplementation(
        async (command) => {
          schedulerCalls.push(command as CreateScheduleCommand);
          return { ScheduleArn: "arn:aws:scheduler:test" } as never;
        }
      );

      const res = await bookSlotHandler(
        makeEvent("POST", {
          body: {
            studentName: "Ananya Rao",
            wingId: "wing-a",
            timeSlot: "07:00-07:15",
            slotDate: "2099-01-01",
            applianceType: "GEYSER",
            watts: 2000,
          },
        })
      );

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body ?? "{}");
      expect(body.booking.status).toBe("BOOKED");
      expect(body.slot.activeWatts).toBe(2000);
      expect(body.slot.bookingCount).toBe(1);

      const updateCmd = commands.find(
        (c): c is UpdateCommand => c instanceof UpdateCommand
      );
      expect(updateCmd?.input.ConditionExpression).toContain(
        "activeWatts <= :maxAllowed"
      );
      expect(updateCmd?.input.ExpressionAttributeValues?.[":maxAllowed"]).toBe(
        4000
      );

      expect(schedulerCalls).toHaveLength(2);
      expect(schedulerCalls[0].input.ScheduleExpression).toBe(
        "at(2099-01-01T07:00:00)"
      );
      expect(schedulerCalls[1].input.ScheduleExpression).toBe(
        "at(2099-01-01T07:15:00)"
      );
      expect(schedulerCalls[0].input.ActionAfterCompletion).toBe("DELETE");
    });

    it("returns HTTP 409 with the nearest open time slot when capacity ConditionExpression fails", async () => {
      vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
        async (command) => {
          if (command instanceof GetCommand) {
            return {
              Item: {
                PK: "WING#wing-a",
                SK: "CONFIG",
                wingId: "wing-a",
                maxWatts: 6000,
                slotDurationMinutes: 15,
              },
            } as never;
          }
          if (command instanceof UpdateCommand) {
            throw conditionalCheckError();
          }
          if (command instanceof QueryCommand) {
            return {
              Items: [
                {
                  PK: "WING#wing-a",
                  SK: "SLOT#2099-01-01#07:00-07:15",
                  wingId: "wing-a",
                  slotDate: "2099-01-01",
                  timeSlot: "07:00-07:15",
                  activeWatts: 5000,
                  bookingCount: 3,
                },
                {
                  PK: "WING#wing-a",
                  SK: "SLOT#2099-01-01#07:15-07:30",
                  wingId: "wing-a",
                  slotDate: "2099-01-01",
                  timeSlot: "07:15-07:30",
                  activeWatts: 4500,
                  bookingCount: 3,
                },
                {
                  PK: "WING#wing-a",
                  SK: "SLOT#2099-01-01#06:45-07:00",
                  wingId: "wing-a",
                  slotDate: "2099-01-01",
                  timeSlot: "06:45-07:00",
                  activeWatts: 2000,
                  bookingCount: 1,
                },
              ],
            } as never;
          }
          throw new Error("Unexpected command");
        }
      );

      const schedulerSpy = vi.spyOn(SchedulerClient.prototype, "send");

      const res = await bookSlotHandler(
        makeEvent("POST", {
          body: {
            studentName: "Vikram Joshi",
            wingId: "wing-a",
            timeSlot: "07:00-07:15",
            slotDate: "2099-01-01",
            applianceType: "GEYSER",
            watts: 2000,
          },
        })
      );

      expect(res.statusCode).toBe(409);
      const body = JSON.parse(res.body ?? "{}");
      expect(body.code).toBe("CAPACITY_EXCEEDED");
      expect(body.details.nearestOpenSlot.timeSlot).toBe("06:45-07:00");
      expect(body.details.nearestOpenSlot.availableWatts).toBe(4000);
      expect(schedulerSpy).not.toHaveBeenCalled();
    });
  });

  describe("skipSlot (POST /skip)", () => {
    it("marks booking SKIPPED, decrements activeWatts, pops earliest WaitlistEntry, and publishes to SNS", async () => {
      const updateCommands: UpdateCommand[] = [];
      vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
        async (command) => {
          if (command instanceof UpdateCommand) {
            updateCommands.push(command);
            expect(command.input.TableName).toBe("GeyserGridTable");
            const pk = String(command.input.Key?.PK ?? "");
            const sk = String(command.input.Key?.SK ?? "");

            if (pk === "BOOKING#bkg-101" && sk === "METADATA") {
              return {
                Attributes: {
                  PK: pk,
                  SK: sk,
                  bookingId: "bkg-101",
                  studentName: "Aarav Sharma",
                  wingId: "wing-a",
                  slotDate: "2026-12-22",
                  timeSlot: "07:00-07:15",
                  applianceType: "GEYSER",
                  watts: 2000,
                  status: "SKIPPED",
                },
              } as never;
            }
            if (pk === "WING#wing-a" && sk === "SLOT#2026-12-22#07:00-07:15") {
              return {
                Attributes: {
                  PK: pk,
                  SK: sk,
                  wingId: "wing-a",
                  slotDate: "2026-12-22",
                  timeSlot: "07:00-07:15",
                  activeWatts: 1500,
                  bookingCount: 1,
                },
              } as never;
            }
            if (pk === "WAITLIST#wing-a#07:00-07:15") {
              return {
                Attributes: {
                  PK: pk,
                  SK: sk,
                  waitlistId: "wl-201",
                  studentName: "Rohan Verma",
                  wingId: "wing-a",
                  timeSlot: "07:00-07:15",
                  applianceType: "GEYSER",
                  watts: 2000,
                  status: "PROMOTED",
                  createdAt: "2026-12-22T06:50:00.000Z",
                },
              } as never;
            }
          }
          if (command instanceof QueryCommand) {
            expect(command.input.TableName).toBe("GeyserGridTable");
            expect(command.input.ExpressionAttributeValues?.[":pk"]).toBe(
              "WAITLIST#wing-a#07:00-07:15"
            );
            return {
              Items: [
                {
                  PK: "WAITLIST#wing-a#07:00-07:15",
                  SK: "2026-12-22T06:50:00.000Z#wl-201",
                  waitlistId: "wl-201",
                  studentName: "Rohan Verma",
                  wingId: "wing-a",
                  timeSlot: "07:00-07:15",
                  applianceType: "GEYSER",
                  watts: 2000,
                  status: "WAITING",
                  createdAt: "2026-12-22T06:50:00.000Z",
                },
                {
                  PK: "WAITLIST#wing-a#07:00-07:15",
                  SK: "2026-12-22T06:52:00.000Z#wl-202",
                  waitlistId: "wl-202",
                  studentName: "Meera",
                  wingId: "wing-a",
                  timeSlot: "07:00-07:15",
                  applianceType: "IRON",
                  watts: 1200,
                  status: "WAITING",
                  createdAt: "2026-12-22T06:52:00.000Z",
                },
              ],
            } as never;
          }
          throw new Error("Unexpected DynamoDB command");
        }
      );

      const snsCalls: PublishCommand[] = [];
      vi.spyOn(SNSClient.prototype, "send").mockImplementation(
        async (command) => {
          snsCalls.push(command as PublishCommand);
          return { MessageId: "sns-msg-1" } as never;
        }
      );

      const res = await skipSlotHandler(
        makeEvent("POST", {
          body: { bookingId: "bkg-101" },
        })
      );

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body ?? "{}");
      expect(body.booking.status).toBe("SKIPPED");
      expect(body.slot.activeWatts).toBe(1500);
      expect(body.poppedWaitlistEntry.waitlistId).toBe("wl-201");
      expect(body.poppedWaitlistEntry.status).toBe("PROMOTED");
      expect(body.notificationMessageId).toBe("sns-msg-1");

      const slotUpdate = updateCommands.find(
        (c) => c.input.Key?.PK === "WING#wing-a"
      );
      expect(slotUpdate?.input.UpdateExpression).toContain(
        "activeWatts = activeWatts - :watts"
      );

      expect(snsCalls).toHaveLength(1);
      expect(snsCalls[0].input.TopicArn).toBe(
        "arn:aws:sns:ap-south-1:123456789012:SlotAlertsTopic"
      );
      const snsMessage = JSON.parse(snsCalls[0].input.Message ?? "{}");
      expect(snsMessage.event).toBe("SLOT_OPENED");
      expect(snsMessage.freedWatts).toBe(2000);
      expect(snsMessage.poppedWaitlistEntry.waitlistId).toBe("wl-201");
    });

    it("returns 409 without decrementing activeWatts if booking is already SKIPPED", async () => {
      vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(
        async (command) => {
          if (command instanceof UpdateCommand) {
            throw conditionalCheckError();
          }
          if (command instanceof GetCommand) {
            return {
              Item: {
                PK: "BOOKING#bkg-101",
                SK: "METADATA",
                bookingId: "bkg-101",
                status: "SKIPPED",
              },
            } as never;
          }
          throw new Error("Unexpected command");
        }
      );

      const snsSpy = vi.spyOn(SNSClient.prototype, "send");

      const res = await skipSlotHandler(
        makeEvent("POST", {
          body: { bookingId: "bkg-101" },
        })
      );

      expect(res.statusCode).toBe(409);
      const body = JSON.parse(res.body ?? "{}");
      expect(body.code).toBe("INVALID_STATUS_TRANSITION");
      expect(snsSpy).not.toHaveBeenCalled();
    });
  });
});
