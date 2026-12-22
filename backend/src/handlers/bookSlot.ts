import { randomUUID } from "node:crypto";
import {
  CreateScheduleCommand,
  DeleteScheduleCommand,
  FlexibleTimeWindowMode,
} from "@aws-sdk/client-scheduler";
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import {
  BookSlotRequestSchema,
  WingConfigSchema,
  type SlotBooking,
  type WingConfig,
} from "@shared/index";
import {
  getDynamoDocClient,
  getRequiredEnv,
  getSchedulerClient,
  getTableName,
  isConditionalCheckFailed,
} from "../lib/clients";
import {
  conflict,
  created,
  methodNotAllowed,
  notFound,
  parseJsonBody,
  validationError,
  withErrorHandling,
} from "../lib/response";
import {
  BOOKING_METADATA_SK,
  SlotUsageRecordSchema,
  WING_CONFIG_SK,
  bookingPk,
  buildOneTimeScheduleExpression,
  buildSlotKey,
  findNearestOpenSlot,
  getAppTimezone,
  getTodayDateString,
  mergeWingSlotStatuses,
  parseTimeSlot,
  queryWingDailySlots,
  slotUsageSk,
  wingPk,
  type SlotUsageRecord,
} from "../lib/slots";

async function releaseReservedSlot(
  tableName: string,
  wingId: string,
  slotDate: string,
  timeSlot: string,
  watts: number
): Promise<void> {
  await getDynamoDocClient().send(
    new UpdateCommand({
      TableName: tableName,
      Key: { PK: wingPk(wingId), SK: slotUsageSk(slotDate, timeSlot) },
      UpdateExpression:
        "SET activeWatts = activeWatts - :watts, bookingCount = bookingCount - :one",
      ConditionExpression: "activeWatts >= :watts AND bookingCount >= :one",
      ExpressionAttributeValues: {
        ":watts": watts,
        ":one": 1,
      },
    })
  );
}

async function createOneTimeBookingSchedule(params: {
  scheduleName: string;
  scheduleExpression: string;
  timezone: string;
  targetArn: string;
  roleArn: string;
  payload: Record<string, unknown>;
}): Promise<void> {
  await getSchedulerClient().send(
    new CreateScheduleCommand({
      Name: params.scheduleName,
      ScheduleExpression: params.scheduleExpression,
      ScheduleExpressionTimezone: params.timezone,
      FlexibleTimeWindow: { Mode: FlexibleTimeWindowMode.OFF },
      ActionAfterCompletion: "DELETE",
      Target: {
        Arn: params.targetArn,
        RoleArn: params.roleArn,
        Input: JSON.stringify(params.payload),
      },
    })
  );
}

async function reserveSlotCapacity(params: {
  tableName: string;
  wing: WingConfig;
  slotDate: string;
  slotKey: string;
  timeSlot: string;
  watts: number;
}): Promise<SlotUsageRecord | null> {
  try {
    // DynamoDB ConditionExpression does not support '+' arithmetic, so we enforce
    // activeWatts + reqWatts <= maxWatts via activeWatts <= (maxWatts - reqWatts).
    const reserveResult = await getDynamoDocClient().send(
      new UpdateCommand({
        TableName: params.tableName,
        Key: {
          PK: wingPk(params.wing.wingId),
          SK: slotUsageSk(params.slotDate, params.timeSlot),
        },
        UpdateExpression:
          "SET activeWatts = if_not_exists(activeWatts, :zero) + :reqWatts, " +
          "bookingCount = if_not_exists(bookingCount, :zero) + :one, " +
          "entityType = :entityType, wingId = :wingId, slotKey = :slotKey, " +
          "slotDate = :slotDate, timeSlot = :timeSlot",
        ConditionExpression:
          "(attribute_not_exists(activeWatts) AND :reqWatts <= :maxWatts) OR activeWatts <= :maxAllowed",
        ExpressionAttributeValues: {
          ":zero": 0,
          ":one": 1,
          ":reqWatts": params.watts,
          ":maxWatts": params.wing.maxWatts,
          ":maxAllowed": params.wing.maxWatts - params.watts,
          ":entityType": "SLOT_USAGE",
          ":wingId": params.wing.wingId,
          ":slotKey": params.slotKey,
          ":slotDate": params.slotDate,
          ":timeSlot": params.timeSlot,
        },
        ReturnValues: "ALL_NEW",
      })
    );
    return SlotUsageRecordSchema.parse(reserveResult.Attributes);
  } catch (error) {
    if (isConditionalCheckFailed(error)) {
      return null;
    }
    throw error;
  }
}

async function scheduleBookingLifecycle(params: {
  booking: SlotBooking;
  slotDate: string;
  startTime: string;
  endTime: string;
  timezone: string;
  targetArn: string;
  roleArn: string;
}) {
  const startScheduleName = `booking-${params.booking.bookingId}-start`;
  const endScheduleName = `booking-${params.booking.bookingId}-end`;
  const startExpression = buildOneTimeScheduleExpression(
    params.slotDate,
    params.startTime,
    params.timezone
  );
  const endExpression = buildOneTimeScheduleExpression(
    params.slotDate,
    params.endTime,
    params.timezone
  );

  let startCreated = false;
  try {
    await createOneTimeBookingSchedule({
      scheduleName: startScheduleName,
      scheduleExpression: startExpression,
      timezone: params.timezone,
      targetArn: params.targetArn,
      roleArn: params.roleArn,
      payload: {
        action: "SLOT_START",
        bookingId: params.booking.bookingId,
        wingId: params.booking.wingId,
        slotDate: params.slotDate,
        timeSlot: params.booking.timeSlot,
        watts: params.booking.watts,
      },
    });
    startCreated = true;

    await createOneTimeBookingSchedule({
      scheduleName: endScheduleName,
      scheduleExpression: endExpression,
      timezone: params.timezone,
      targetArn: params.targetArn,
      roleArn: params.roleArn,
      payload: {
        action: "SLOT_END",
        bookingId: params.booking.bookingId,
        wingId: params.booking.wingId,
        slotDate: params.slotDate,
        timeSlot: params.booking.timeSlot,
        watts: params.booking.watts,
      },
    });

    return {
      startScheduleName,
      startExpression,
      endScheduleName,
      endExpression,
    };
  } catch (error) {
    if (startCreated) {
      await getSchedulerClient()
        .send(new DeleteScheduleCommand({ Name: startScheduleName }))
        .catch(() => {});
    }
    throw error;
  }
}

export const handler = withErrorHandling(
  async (
    event: APIGatewayProxyEventV2
  ): Promise<APIGatewayProxyStructuredResultV2> => {
    if (event.requestContext.http.method !== "POST") {
      return methodNotAllowed(event.requestContext.http.method);
    }

    const parsedBody = parseJsonBody(event.body);
    if (!parsedBody.ok) return parsedBody.response;

    const parsed = BookSlotRequestSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const input = parsed.data;
    const parsedTimeSlot = parseTimeSlot(input.timeSlot)!;
    const timezone = getAppTimezone();
    const slotDate = input.slotDate ?? getTodayDateString(timezone);
    const slotKey = buildSlotKey(slotDate, input.timeSlot);

    const tableName = getTableName();
    const targetArn = getRequiredEnv("SCHEDULER_TARGET_ARN");
    const roleArn = getRequiredEnv("SCHEDULER_ROLE_ARN");
    const ddb = getDynamoDocClient();

    const wingResult = await ddb.send(
      new GetCommand({
        TableName: tableName,
        Key: { PK: wingPk(input.wingId), SK: WING_CONFIG_SK },
      })
    );

    if (!wingResult.Item) {
      return notFound(`Wing "${input.wingId}" not found`, "WING_NOT_FOUND");
    }

    const wing = WingConfigSchema.parse(wingResult.Item);
    const updatedSlot = await reserveSlotCapacity({
      tableName,
      wing,
      slotDate,
      slotKey,
      timeSlot: input.timeSlot,
      watts: input.watts,
    });

    if (!updatedSlot) {
      const dailyRecords = await queryWingDailySlots(
        tableName,
        wing.wingId,
        slotDate
      );
      const mergedSlots = mergeWingSlotStatuses(
        wing.maxWatts,
        wing.slotDurationMinutes,
        dailyRecords
      );
      const nearestOpenSlot = findNearestOpenSlot(
        mergedSlots,
        input.timeSlot,
        input.watts,
        wing.maxWatts
      );

      return conflict(
        "Wing power capacity exceeded for this time slot",
        {
          wingId: wing.wingId,
          slotDate,
          timeSlot: input.timeSlot,
          maxWatts: wing.maxWatts,
          requestedWatts: input.watts,
          nearestOpenSlot,
          suggestWaitlist: true,
        },
        "CAPACITY_EXCEEDED"
      );
    }

    const booking: SlotBooking = {
      bookingId: `bkg-${randomUUID().slice(0, 8)}`,
      studentName: input.studentName,
      wingId: input.wingId,
      timeSlot: input.timeSlot,
      applianceType: input.applianceType,
      watts: input.watts,
      status: "BOOKED",
    };

    try {
      await ddb.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            PK: bookingPk(booking.bookingId),
            SK: BOOKING_METADATA_SK,
            entityType: "BOOKING",
            ...booking,
            slotDate,
            slotKey,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        })
      );
    } catch (error) {
      await releaseReservedSlot(
        tableName,
        wing.wingId,
        slotDate,
        input.timeSlot,
        input.watts
      ).catch(() => {});
      throw error;
    }

    let schedules;
    try {
      schedules = await scheduleBookingLifecycle({
        booking,
        slotDate,
        startTime: parsedTimeSlot.startTime,
        endTime: parsedTimeSlot.endTime,
        timezone,
        targetArn,
        roleArn,
      });
    } catch (error) {
      await ddb
        .send(
          new DeleteCommand({
            TableName: tableName,
            Key: { PK: bookingPk(booking.bookingId), SK: BOOKING_METADATA_SK },
          })
        )
        .catch(() => {});
      await releaseReservedSlot(
        tableName,
        wing.wingId,
        slotDate,
        input.timeSlot,
        input.watts
      ).catch(() => {});
      throw error;
    }

    return created({
      booking,
      slot: {
        timeSlot: updatedSlot.timeSlot,
        slotDate: updatedSlot.slotDate,
        activeWatts: updatedSlot.activeWatts,
        bookingCount: updatedSlot.bookingCount,
        availableWatts: Math.max(0, wing.maxWatts - updatedSlot.activeWatts),
      },
      schedules,
    });
  }
);
