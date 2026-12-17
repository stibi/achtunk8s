import { DurableObject } from "cloudflare:workers";
import { armed, beaten, type CheckState, delivered, missed, wakeAt } from "./check-state.ts";
import { type Check, loadConfig, watchedCheck } from "./config.ts";
import type { Env } from "./env.ts";
import { sendAlert } from "./irm.ts";
import type { BeatPayload } from "./payload.ts";

const stateKey = "state";

/**
 * One check: its last beat, its deadline (the object's alarm) and what Grafana IRM was
 * told. The Worker addresses it by the check's id and has already authenticated the beat.
 */
export class CheckObject extends DurableObject<Env> {
  private turn: Promise<void> = Promise.resolve();

  /** A beat arrived: the deadline moves out, and an open incident resolves or changes. */
  beat(checkId: string, payload: BeatPayload | null): Promise<CheckState> {
    return this.inTurn(async () => {
      const check = this.check(checkId);
      const now = Date.now();
      return this.settle(beaten((await this.state()) ?? armed(check, now), check, payload, now));
    });
  }

  /**
   * Makes sure the check is watched, without relying on its alarm: one that was never
   * beaten gets its first deadline, one past its deadline is marked missing, a waiting
   * notification is tried again, and a lost alarm is set again.
   */
  arm(checkId: string): Promise<CheckState> {
    return this.inTurn(async () => {
      const check = this.check(checkId);
      const now = Date.now();
      const stored = await this.state();
      if (stored === null) {
        return this.settle(armed(check, now));
      }
      const state = missed(stored, check, now);
      const alarmLost = wakeAt(state, now) !== null && (await this.ctx.storage.getAlarm()) === null;
      return state !== stored || state.outbox.length > 0 || alarmLost ? this.settle(state) : state;
    });
  }

  /** What the check stores; null when it was never armed or beaten. */
  async status(): Promise<CheckState | null> {
    return await this.state();
  }

  /** The deadline passed, or a delivery is due for another try. Runs at least once. */
  override alarm(): Promise<void> {
    return this.inTurn(async () => {
      const state = await this.state();
      if (state === null) {
        return;
      }
      const check = watchedCheck(loadConfig(this.env), state.checkId);
      if (check === undefined) {
        // Removed from the configuration: forget it. An alert still open in IRM stays open.
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        return;
      }
      await this.settle(missed(state, check, Date.now()));
    });
  }

  /**
   * One beat, arm or alarm at a time. A delivery waits for IRM, and the object takes other
   * calls meanwhile: without turns, a beat could resolve an incident while its alert is
   * still on the way, and IRM would get the two in the wrong order.
   */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work);
    this.turn = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private check(checkId: string): Check {
    const check = watchedCheck(loadConfig(this.env), checkId);
    if (check === undefined) {
      throw new Error(`The check ${checkId} is not configured`);
    }
    return check;
  }

  private async state(): Promise<CheckState | null> {
    return (await this.ctx.storage.get<CheckState>(stateKey)) ?? null;
  }

  /**
   * Stores the state with its alarm, then delivers what waits in the outbox, in order. The
   * state is stored first, so a notification survives a failed delivery or a crash, and
   * the alarm retries it. A crash between IRM's answer and the second store sends it
   * twice, which IRM groups by the incident's id.
   */
  private async settle(state: CheckState): Promise<CheckState> {
    await this.store(state);
    let current = state;
    for (const notification of state.outbox) {
      const delivery = await sendAlert(loadConfig(this.env).irmWebhookUrl, notification);
      if (!delivery.ok) {
        console.warn(`${state.checkId}: ${notification.state} not delivered: ${delivery.error}`);
        break;
      }
      current = delivered(current, Date.now());
    }
    if (current !== state) {
      await this.store(current);
    }
    return current;
  }

  private async store(state: CheckState): Promise<void> {
    await this.ctx.storage.put(stateKey, state);
    const wake = wakeAt(state, Date.now());
    if (wake === null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(wake);
    }
  }
}
