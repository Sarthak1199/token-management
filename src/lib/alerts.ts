"use client";
import type { Stage } from "./domain/types";

/** Best effort alerts: each part may be unavailable, and that is fine. */

let audio: AudioContext | null = null;
let wake: WakeLockSentinel | null = null;

/** Call from a tap (booking) so the browser lets us play sound and ask for notifications later. */
export function unlockAlerts() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx && !audio) audio = new Ctx();
    void audio?.resume();
  } catch {}
  try {
    if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
  } catch {}
}

function beep(times: number) {
  if (!audio) return;
  try {
    for (let i = 0; i < times; i++) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = 880;
      g.gain.value = 0.15;
      o.connect(g).connect(audio.destination);
      const t = audio.currentTime + i * 0.35;
      o.start(t);
      o.stop(t + 0.2);
    }
  } catch {}
}

export const ALERT_TEXT: Partial<Record<Stage, { title: string; body: string; beeps: number }>> = {
  near: { title: "5 or fewer ahead", body: "Please reach the clinic soon. Your turn is close.", beeps: 1 },
  almost: { title: "You are almost up", body: "Please be in the waiting room.", beeps: 2 },
  turn: { title: "It is your turn", body: "Please go in to see Dr. Lipy Gupta.", beeps: 3 },
  held: { title: "Your token is on hold", body: "Please come to the reception desk.", beeps: 2 },
  skipped: { title: "Your token was skipped", body: "We could not find you when your turn came. Please speak to the reception.", beeps: 1 },
};
const COPY = ALERT_TEXT;

export function fireAlert(stage: Stage, tokenNo: number) {
  const c = COPY[stage];
  if (!c) return;
  try {
    navigator.vibrate?.(stage === "turn" ? [300, 150, 300, 150, 300] : [250, 120, 250]);
  } catch {}
  beep(c.beeps);
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(`Token #${tokenNo}: ${c.title}`, { body: c.body, tag: "token-stage" });
    }
  } catch {}
}

export async function holdScreenAwake(on: boolean) {
  try {
    if (on && !wake && "wakeLock" in navigator) {
      wake = await navigator.wakeLock.request("screen");
      wake.addEventListener("release", () => (wake = null));
    } else if (!on && wake) {
      await wake.release();
      wake = null;
    }
  } catch {}
}
