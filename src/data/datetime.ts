import { TZDate } from "@date-fns/tz";
import type { HassEntityState } from "home-assistant-js-websocket";
import {
  fromEpochMilliseconds,
  toZonedDateTimeISO,
} from "temporal-polyfill/fns/Instant";
import { fromFields, withFields } from "temporal-polyfill/fns/ZonedDateTime";
import { toZonedDate } from "../common/datetime/to-zoned-date";
import type { HomeAssistantApi } from "../types";
import { UNAVAILABLE, UNKNOWN } from "./entity/entity";

export const setDateTimeValue = (
  callService: HomeAssistantApi["callService"],
  entityId: string,
  datetime: Date
) =>
  callService("datetime", "set_value", {
    entity_id: entityId,
    // A TZDate would be sent with its own offset instead of in UTC
    datetime: new Date(datetime.getTime()).toISOString(),
  });

export const setDateTimeFromInputs = (
  callService: HomeAssistantApi["callService"],
  entity: HassEntityState,
  timeZone: string,
  date?: string,
  time?: string
) => {
  if (!date || !time || entity.state === UNAVAILABLE) {
    return;
  }
  const initial = entity.state === UNKNOWN;
  const current = toZonedDate(initial ? date : entity.state, timeZone);
  // Match the display fallback on browsers without longOffset support.
  if (!(current instanceof TZDate)) {
    return setDateTimeValue(
      callService,
      entity.entity_id,
      new Date(`${date}T${time}`)
    );
  }

  // TZDate setters pass through the browser's clock, which can repeat or
  // skip a different hour than the profile time zone.
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute, second = 0] = time.split(":").map(Number);
  const fields = { year, month, day, hour, minute, second };
  const value = initial
    ? fromFields({ ...fields, timeZone })
    : withFields(
        toZonedDateTimeISO(fromEpochMilliseconds(current.getTime()), timeZone),
        fields
      );
  return setDateTimeValue(
    callService,
    entity.entity_id,
    new Date(value.epochMilliseconds)
  );
};
