import { PublishCommand } from "@aws-sdk/client-sns";
import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import {
  SkipSlotRequestSchema,
  SlotBookingSchema,
  WaitlistEntrySchema,
  type WaitlistEntry,
} from "@shared/index";
import {
  getDynamoDocClient,
  getRequiredEnv,
  getSnsClient,
  getTableName,
  isConditionalCheckFailed,
  isRecord,
} from "../lib/clients";
import {
  conflict,
  methodNotAllowed,
  notFound,
  ok,
  parseJsonBody,
  validationError,
  withErrorHandling,
} from "../lib/response";
import {
  BOOKING_METADATA_SK,
  SlotUsageRecordSchema,
  StoredBookingSchema,
  bookingPk,
  getAppTimezone,
  getTodayDateString,
  slotUsageSk,
  waitlistPk,
  waitlistSk,
  wingPk,
  type StoredBooking,
} from "../lib/slots";

async function popEarliestWaitlistEntry(
  tableName: string,
  wingId: string,
  timeSlot: string
): Promise<WaitlistEntry | null> {
  const ddb = getDynamoDocClient();
  const pk = waitlistPk(wingId, timeSlot);
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const queryResult = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk",
        FilterExpression: "#status = :waiting",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":pk": pk,
          ":waiting": "WAITING",
        },
        ScanIndexForward: true,
        ExclusiveStartKey: exclusiveStartKey,
      })
    );

    for (const rawCandidate of queryResult.Items ?? []) {
      const candidate = WaitlistEntrySchema.parse(rawCandidate);
      const sk =
        isRecord(rawCandidate) && typeof rawCandidate.SK === "string"
          ? rawCandidate.SK
          : waitlistSk(candidate.createdAt, candidate.waitlistId);

      try {
        const popResult = await ddb.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: pk, SK: sk },
            UpdateExpression:
              "SET #status = :promoted, promotedAt = :promotedAt",
            ConditionExpression: "#status = :waiting",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":promoted": "PROMOTED",
              ":promotedAt": new Date().toISOString(),
              ":waiting": "WAITING",
            },
            ReturnValues: "ALL_NEW",
          })
        );
        return WaitlistEntrySchema.parse(popResult.Attributes);
      } catch (error) {
        if (isConditionalCheckFailed(error)) {
          // Another concurrent skipSlot claimed this entry; try the next earliest candidate.
          continue;
        }
        throw error;
      }
    }

    exclusiveStartKey = queryResult.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return null;
}

async function markBookingSkipped(
  tableName: string,
  bookingId: string
): Promise<
  | { ok: true; booking: StoredBooking }
  | { ok: false; response: APIGatewayProxyStructuredResultV2 }
> {
  const ddb = getDynamoDocClient();
  const bookingKey = { PK: bookingPk(bookingId), SK: BOOKING_METADATA_SK };

  try {
    const updateResult = await ddb.send(
      new UpdateCommand({
        TableName: tableName,
        Key: bookingKey,
        UpdateExpression: "SET #status = :skipped, skippedAt = :skippedAt",
        ConditionExpression:
          "attribute_exists(PK) AND (#status = :booked OR #status = :active)",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":skipped": "SKIPPED",
          ":skippedAt": new Date().toISOString(),
          ":booked": "BOOKED",
          ":active": "ACTIVE",
        },
        ReturnValues: "ALL_NEW",
      })
    );
    return {
      ok: true,
      booking: StoredBookingSchema.parse(updateResult.Attributes),
    };
  } catch (error) {
    if (!isConditionalCheckFailed(error)) {
      throw error;
    }

    const existingResult = await ddb.send(
      new GetCommand({ TableName: tableName, Key: bookingKey })
    );

    if (!isRecord(existingResult.Item)) {
      return {
        ok: false,
        response: notFound(
          `Booking "${bookingId}" not found`,
          "BOOKING_NOT_FOUND"
        ),
      };
    }

    const currentStatus =
      typeof existingResult.Item.status === "string"
        ? existingResult.Item.status
        : "UNKNOWN";

    return {
      ok: false,
      response: conflict(
        `Booking "${bookingId}" cannot be skipped from status "${currentStatus}"`,
        { bookingId, status: currentStatus },
        "INVALID_STATUS_TRANSITION"
      ),
    };
  }
}

export const handler = withErrorHandling(
  async (
    event: APIGatewayProxyEventV2
  ): Promise<APIGatewayProxyStructuredResultV2> => {
    const method = event.requestContext.http.method;
    if (method !== "POST" && method !== "PATCH") {
      return methodNotAllowed(method);
    }

    let bodyPayload: Record<string, unknown> = {};
    if (event.body) {
      const parsedBody = parseJsonBody(event.body);
      if (!parsedBody.ok) return parsedBody.response;
      if (isRecord(parsedBody.data)) {
        bodyPayload = parsedBody.data;
      }
    }

    const parsed = SkipSlotRequestSchema.safeParse({
      ...bodyPayload,
      ...(event.pathParameters?.bookingId
        ? { bookingId: event.pathParameters.bookingId }
        : {}),
    });

    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const { bookingId } = parsed.data;
    const tableName = getTableName();
    const topicArn = getRequiredEnv("SLOT_ALERTS_TOPIC_ARN");

    const skipResult = await markBookingSkipped(tableName, bookingId);
    if (!skipResult.ok) return skipResult.response;

    const skippedBooking = skipResult.booking;
    const slotDate =
      skippedBooking.slotDate ??
      parsed.data.slotDate ??
      getTodayDateString(getAppTimezone());

    const slotUpdateResult = await getDynamoDocClient().send(
      new UpdateCommand({
        TableName: tableName,
        Key: {
          PK: wingPk(skippedBooking.wingId),
          SK: slotUsageSk(slotDate, skippedBooking.timeSlot),
        },
        UpdateExpression:
          "SET activeWatts = activeWatts - :watts, bookingCount = bookingCount - :one",
        ConditionExpression: "activeWatts >= :watts AND bookingCount >= :one",
        ExpressionAttributeValues: {
          ":watts": skippedBooking.watts,
          ":one": 1,
        },
        ReturnValues: "ALL_NEW",
      })
    );

    const updatedSlot = SlotUsageRecordSchema.parse(slotUpdateResult.Attributes);
    const poppedWaitlistEntry = await popEarliestWaitlistEntry(
      tableName,
      skippedBooking.wingId,
      skippedBooking.timeSlot
    );

    const snsResult = await getSnsClient().send(
      new PublishCommand({
        TopicArn: topicArn,
        Subject: `Slot opened: ${skippedBooking.wingId} (${skippedBooking.timeSlot})`,
        Message: JSON.stringify({
          event: "SLOT_OPENED",
          message: `Slot ${skippedBooking.timeSlot} in ${skippedBooking.wingId} just opened up (${skippedBooking.watts}W freed).`,
          wingId: skippedBooking.wingId,
          slotDate,
          timeSlot: skippedBooking.timeSlot,
          freedWatts: skippedBooking.watts,
          remainingActiveWatts: updatedSlot.activeWatts,
          poppedWaitlistEntry,
        }),
      })
    );

    return ok({
      booking: SlotBookingSchema.parse(skippedBooking),
      slot: {
        wingId: updatedSlot.wingId,
        slotDate,
        timeSlot: skippedBooking.timeSlot,
        activeWatts: updatedSlot.activeWatts,
        bookingCount: updatedSlot.bookingCount,
      },
      poppedWaitlistEntry,
      notificationMessageId: snsResult.MessageId ?? null,
    });
  }
);
