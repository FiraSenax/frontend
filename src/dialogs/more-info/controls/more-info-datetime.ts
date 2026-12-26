import { format } from "date-fns";
import type { HassEntityState } from "home-assistant-js-websocket";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators";
import { resolveTimeZone } from "../../../common/datetime/resolve-time-zone";
import { toZonedDate } from "../../../common/datetime/to-zoned-date";
import { consume } from "../../../common/decorators/consume";
import "../../../components/ha-date-input";
import type { HaDateInput } from "../../../components/ha-date-input";
import "../../../components/ha-time-input";
import type { HaTimeInput } from "../../../components/ha-time-input";
import {
  apiContext,
  configContext,
  internationalizationContext,
} from "../../../data/context";
import { setDateTimeFromInputs } from "../../../data/datetime";
import { UNAVAILABLE, UNKNOWN } from "../../../data/entity/entity";
import type { FrontendLocaleData } from "../../../data/translation";
import type { HomeAssistantApi } from "../../../types";

@customElement("more-info-datetime")
class MoreInfoDatetime extends LitElement {
  @property({ attribute: false }) public stateObj?: HassEntityState;

  @state()
  @consume({
    context: internationalizationContext,
    subscribe: true,
    transform: ({ locale }) => locale,
  })
  private _locale!: FrontendLocaleData;

  @state()
  @consume({
    context: configContext,
    subscribe: true,
    transform: ({ config }) => config.time_zone,
  })
  private _serverTimeZone!: string;

  @state()
  @consume({ context: apiContext, subscribe: true })
  private _api!: HomeAssistantApi;

  @query("ha-date-input") private _dateInput?: HaDateInput;

  @query("ha-time-input") private _timeInput?: HaTimeInput;

  private get _timeZone(): string {
    return resolveTimeZone(this._locale.time_zone, this._serverTimeZone);
  }

  protected render() {
    if (!this.stateObj || this.stateObj.state === UNAVAILABLE) {
      return nothing;
    }

    const dateObj =
      this.stateObj.state === UNKNOWN
        ? undefined
        : toZonedDate(this.stateObj.state, this._timeZone);
    const time = dateObj ? format(dateObj, "HH:mm:ss") : undefined;
    const date = dateObj ? format(dateObj, "yyyy-MM-dd") : undefined;

    return html`<ha-date-input
        .locale=${this._locale}
        .value=${date}
        @value-changed=${this._valueChanged}
      >
      </ha-date-input>
      <ha-time-input
        .value=${time}
        .locale=${this._locale}
        @value-changed=${this._valueChanged}
        @click=${this._stopEventPropagation}
      ></ha-time-input>`;
  }

  private _stopEventPropagation(ev: Event): void {
    ev.stopPropagation();
  }

  private _valueChanged(): void {
    const entity = this.stateObj;
    if (!entity) {
      return;
    }
    setDateTimeFromInputs(
      this._api.callService,
      entity,
      this._timeZone,
      this._dateInput?.value,
      this._timeInput?.value
    );
  }

  static styles = css`
    :host {
      display: flex;
      align-items: center;
      justify-content: flex-end;
    }
    ha-date-input + ha-time-input {
      margin-left: var(--ha-space-1);
      margin-inline-start: var(--ha-space-1);
      margin-inline-end: initial;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "more-info-datetime": MoreInfoDatetime;
  }
}
