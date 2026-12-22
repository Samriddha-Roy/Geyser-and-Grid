import { randomUUID } from "node:crypto";
import {
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { z } from "zod";
import {
  CreateWaitlistEntrySchema,
  DEFAULT_WINGS,
  SlotBookingSchema,
  SlotDateSchema,
  UpdateSlotBookingStatusSchema,
  WaitlistEntrySchema,
  WingConfigSchema,
  type WaitlistEntry,
  type WingConfig,
} from "@shared/index";
import {
  getDynamoDocClient,
  getTableName,
  isConditionalCheckFailed,
} from "../lib/clients";
import {
  badRequest,
  conflict,
  created,
  methodNotAllowed,
  notFound,
  ok,
  parseJsonBody,
  validationError,
  withErrorHandling,
} from "../lib/response";
import {
  BOOKING_METADATA_SK,
  StoredBookingSchema,
  WING_CONFIG_SK,
  bookingPk,
  getAppTimezone,
  getTodayDateString,
  slotUsageSk,
  waitlistPk,
  waitlistSk,
  wingPk,
} from "../lib/slots";

const ListQuerySchema = z.object({
  wingId: z.string().min(1).optional(),
  date: SlotDateSchema.optional(),
});

async function scanByEntityType<T>(
  tableName: string,
  entityType: string,
  schema: z.ZodType<T>,
  extraFilter?: { expression: string; values: Record<string, unknown> }
): Promise<T[]> {
  const ddb = getDynamoDocClient();
  const items: T[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  const filterExpression = extraFilter
    ? `entityType = :entityType AND ${extraFilter.expression}`
    : "entityType = :entityType";

  do {
    const result = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: filterExpression,
        ExpressionAttributeValues: {
          ":entityType": entityType,
          ...(extraFilter?.values ?? {}),
        },
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    for (const item of result.Items ?? []) {
      items.push(schema.parse(item));
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return items;
}

async function seedDefaultWings(tableName: string): Promise<WingConfig[]> {
  const ddb = getDynamoDocClient();
  const nowIso = new Date().toISOString();

  await Promise.all(
    DEFAULT_WINGS.map((wing) =>
      ddb.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            PK: wingPk(wing.wingId),
            SK: WING_CONFIG_SK,
            entityType: "WING_CONFIG",
            wingId: wing.wingId,
            maxWatts: wing.maxWatts,
            slotDurationMinutes: wing.slotDurationMinutes,
            updatedAt: nowIso,
          },
        })
      )
    )
  );

  return DEFAULT_WINGS.map((w) => ({ ...w }));
}

async function handleGetWings(
  tableName: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const items = await scanByEntityType(
    tableName,
    "WING_CONFIG",
    WingConfigSchema
  );
  const wings =
    items.length > 0
      ? items.sort((a, b) => a.wingId.localeCompare(b.wingId))
      : await seedDefaultWings(tableName);

  return ok({ wings });
}

async function handleGetBookings(
  event: APIGatewayProxyEventV2,
  tableName: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const parsedQuery = ListQuerySchema.safeParse({
    wingId: event.queryStringParameters?.wingId,
    date: event.queryStringParameters?.date,
  });
  if (!parsedQuery.success) {
    return validationError(parsedQuery.error);
  }

  const { wingId } = parsedQuery.data;
  const slotDate =
    parsedQuery.data.date ?? getTodayDateString(getAppTimezone());

  const items = await scanByEntityType(
    tableName,
    "BOOKING",
    StoredBookingSchema,
    {
      expression: wingId
        ? "slotDate = :slotDate AND wingId = :wingId"
        : "slotDate = :slotDate",
      values: wingId
        ? { ":slotDate": slotDate, ":wingId": wingId }
        : { ":slotDate": slotDate },
    }
  );

  return ok({
    bookings: items.map((item) => SlotBookingSchema.parse(item)),
  });
}

async function handlePatchBooking(
  event: APIGatewayProxyEventV2,
  tableName: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const bookingId = event.pathParameters?.bookingId;
  if (!bookingId) {
    return badRequest("Missing bookingId path parameter");
  }

  const parsedBody = parseJsonBody(event.body);
  if (!parsedBody.ok) return parsedBody.response;

  const parsed = UpdateSlotBookingStatusSchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return validationError(parsed.error);
  }

  const ddb = getDynamoDocClient();
  const key = { PK: bookingPk(bookingId), SK: BOOKING_METADATA_SK };
  const existingRes = await ddb.send(
    new GetCommand({ TableName: tableName, Key: key })
  );

  if (!existingRes.Item) {
    return notFound(`Booking "${bookingId}" not found`, "BOOKING_NOT_FOUND");
  }

  const existing = StoredBookingSchema.parse(existingRes.Item);
  const nextStatus = parsed.data.status;
  const wasActive = existing.status === "BOOKED" || existing.status === "ACTIVE";
  const willRelease = nextStatus === "COMPLETED" || nextStatus === "SKIPPED";

  let updated;
  try {
    const updateRes = await ddb.send(
      new UpdateCommand({
        TableName: tableName,
        Key: key,
        UpdateExpression: "SET #status = :nextStatus, updatedAt = :updatedAt",
        ConditionExpression: "#status = :prevStatus",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":nextStatus": nextStatus,
          ":updatedAt": new Date().toISOString(),
          ":prevStatus": existing.status,
        },
        ReturnValues: "ALL_NEW",
      })
    );
    updated = SlotBookingSchema.parse(updateRes.Attributes);
  } catch (error) {
    if (isConditionalCheckFailed(error)) {
      return conflict(
        `Booking "${bookingId}" status changed concurrently`,
        { bookingId },
        "CONCURRENT_MODIFICATION"
      );
    }
    throw error;
  }

  if (wasActive && willRelease) {
    const slotDate = existing.slotDate ?? getTodayDateString(getAppTimezone());
    await ddb
      .send(
        new UpdateCommand({
          TableName: tableName,
          Key: {
            PK: wingPk(existing.wingId),
            SK: slotUsageSk(slotDate, existing.timeSlot),
          },
          UpdateExpression:
            "SET activeWatts = activeWatts - :watts, bookingCount = bookingCount - :one",
          ConditionExpression: "activeWatts >= :watts AND bookingCount >= :one",
          ExpressionAttributeValues: {
            ":watts": existing.watts,
            ":one": 1,
          },
        })
      )
      .catch((err) => {
        if (!isConditionalCheckFailed(err)) throw err;
      });
  }

  return ok({ booking: updated });
}

async function handleGetWaitlist(
  event: APIGatewayProxyEventV2,
  tableName: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const parsedQuery = ListQuerySchema.safeParse({
    wingId: event.queryStringParameters?.wingId,
  });
  if (!parsedQuery.success) {
    return validationError(parsedQuery.error);
  }

  const { wingId } = parsedQuery.data;
  const items = await scanByEntityType(
    tableName,
    "WAITLIST",
    WaitlistEntrySchema,
    wingId
      ? { expression: "wingId = :wingId", values: { ":wingId": wingId } }
      : undefined
  );

  const waitlist = items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return ok({ waitlist });
}

async function handlePostWaitlist(
  event: APIGatewayProxyEventV2,
  tableName: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const parsedBody = parseJsonBody(event.body);
  if (!parsedBody.ok) return parsedBody.response;

  const parsed = CreateWaitlistEntrySchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return validationError(parsed.error);
  }

  const entry: WaitlistEntry = {
    waitlistId: `wl-${randomUUID().slice(0, 8)}`,
    ...parsed.data,
    status: "WAITING",
    createdAt: new Date().toISOString(),
  };

  await getDynamoDocClient().send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: waitlistPk(entry.wingId, entry.timeSlot),
        SK: waitlistSk(entry.createdAt, entry.waitlistId),
        entityType: "WAITLIST",
        ...entry,
      },
    })
  );

  return created({ entry });
}

async function handlePostReset(
  tableName: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const ddb = getDynamoDocClient();
  const keysToDelete: Array<{ PK: string; SK: string }> = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const scanRes = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        ProjectionExpression: "PK, SK, entityType",
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    for (const item of scanRes.Items ?? []) {
      const entityType =
        typeof item.entityType === "string" ? item.entityType : undefined;
      if (
        (entityType === "SLOT_USAGE" ||
          entityType === "BOOKING" ||
          entityType === "WAITLIST") &&
        typeof item.PK === "string" &&
        typeof item.SK === "string"
      ) {
        keysToDelete.push({ PK: item.PK, SK: item.SK });
      }
    }
    exclusiveStartKey = scanRes.LastEvaluatedKey;
  } while (exclusiveStartKey);

  // DynamoDB BatchWriteItem accepts at most 25 requests per batch.
  for (let i = 0; i < keysToDelete.length; i += 25) {
    const batch = keysToDelete.slice(i, i + 25);
    await ddb.send(
      new BatchWriteCommand({
        RequestItems: {
          [tableName]: batch.map((Key) => ({ DeleteRequest: { Key } })),
        },
      })
    );
  }

  const wings = await seedDefaultWings(tableName);
  return ok({ status: "reset", deletedCount: keysToDelete.length, wings });
}

export const handler = withErrorHandling(
  async (
    event: APIGatewayProxyEventV2
  ): Promise<APIGatewayProxyStructuredResultV2> => {
    const method = event.requestContext.http.method;
    const path = event.rawPath || event.requestContext.http.path || "/";
    const tableName = getTableName();

    if (path.endsWith("/wings")) {
      return method === "GET"
        ? handleGetWings(tableName)
        : methodNotAllowed(method);
    }

    if (path.includes("/bookings")) {
      if (method === "GET") return handleGetBookings(event, tableName);
      if (method === "PATCH") return handlePatchBooking(event, tableName);
      return methodNotAllowed(method);
    }

    if (path.endsWith("/waitlist")) {
      if (method === "GET") return handleGetWaitlist(event, tableName);
      if (method === "POST") return handlePostWaitlist(event, tableName);
      return methodNotAllowed(method);
    }

    if (path.endsWith("/reset")) {
      return method === "POST"
        ? handlePostReset(tableName)
        : methodNotAllowed(method);
    }

    return notFound(`Route ${method} ${path} not found`);
  }
);
