import { Season, WeatherKind } from "../sim/clock.ts";
import { SomaticSymptom } from "../sim/entities/nutrition.ts";
import { ActorState } from "../sim/entities/pool.ts";
import { CommToken } from "../sim/social/communication.ts";
import { PerceivedEmotionCue } from "../sim/social/emotions.ts";
import type { ServerStateFrame } from "../server/protocol.ts";
import { projectWorldToScreen } from "./math.ts";

const TOKEN_LABELS: Record<number, string> = {
  [CommToken.Alarm]: "ALARM",
  [CommToken.Predator]: "PREDATOR",
  [CommToken.Prey]: "PREY",
  [CommToken.Rally]: "RALLY",
  [CommToken.Food]: "FOOD",
  [CommToken.Share]: "SHARE",
  [CommToken.Accuse]: "ACCUSE",
  [CommToken.Appease]: "APPEASE",
  [CommToken.Groom]: "GROOM",
  [CommToken.Fire]: "FIRE",
  [CommToken.North]: "NORTH",
  [CommToken.South]: "SOUTH",
  [CommToken.East]: "EAST",
  [CommToken.West]: "WEST",
  [CommToken.Self]: "SELF",
};

const EMOTION_LABELS: Record<number, string> = {
  [PerceivedEmotionCue.Warm]: "Warm gaze",
  [PerceivedEmotionCue.Guarded]: "Guarded stance",
  [PerceivedEmotionCue.Hostile]: "Hostile glare",
  [PerceivedEmotionCue.Fearful]: "Fearful flinch",
  [PerceivedEmotionCue.GuiltyEvasive]: "Evasive eyes",
  [PerceivedEmotionCue.NeutralMasked]: "Unreadable",
};

const SEASON_LABELS = ["Spring", "Summer", "Autumn", "Winter"];
const WEATHER_LABELS = ["Clear", "Overcast", "Rain", "Snow", "Storm"];

export class DiegeticHud {
  private readonly vignetteEl: HTMLElement;
  private readonly labelsEl: HTMLElement;
  private readonly targetCueEl: HTMLElement;
  private readonly handsEl: HTMLElement;
  private readonly bannerEl: HTMLElement | null;
  private readonly devEl: HTMLElement;
  private readonly radialEl: HTMLElement;
  private devVisible = false;
  private bannerMessage = "";
  private bannerUntilMs = 0;

  constructor() {
    this.vignetteEl = document.getElementById("vignette")!;
    this.labelsEl = document.getElementById("world-labels")!;
    this.targetCueEl = document.getElementById("target-cue")!;
    this.handsEl = document.getElementById("hands-bar")!;
    this.bannerEl = document.getElementById("lineage-banner");
    this.devEl = document.getElementById("dev-drawer")!;
    this.radialEl = document.getElementById("radial-menu")!;
  }

  toggleDev(): void {
    this.devVisible = !this.devVisible;
    this.devEl.style.display = this.devVisible ? "block" : "none";
  }

  setRadialVisible(visible: boolean): void {
    this.radialEl.style.display = visible ? "grid" : "none";
  }

  showBanner(text: string, durationMs = 4500): void {
    this.bannerMessage = text;
    this.bannerUntilMs = performance.now() + durationMs;
  }

  update(
    state: ServerStateFrame,
    viewProj: Float32Array,
    width: number,
    height: number,
    fps: number,
    loadedChunks: number,
    crosshairEntityId: number,
    hitFlash = 0,
  ): void {
    // 1. Screen-edge diegetic vignettes (cold/wet, summer heat, somatic distress, bleeding/wounds, hit flash)
    const mc = state.viewerMicroclimate;
    const som = state.viewerSomatic;
    const hed = state.viewerHedonic;

    const coldAlpha = mc && mc.effectiveTempC < 4 ? Math.min(0.55, (4 - mc.effectiveTempC) * 0.03) : 0;
    const heatAlpha = mc && mc.heatStress > 0.2 ? Math.min(0.42, mc.heatStress * 0.35) : 0;
    const distress = som && som.symptoms.some(
      (s) => s === SomaticSymptom.RabbitStarvation || s === SomaticSymptom.GnawingHunger || s === SomaticSymptom.Nauseous,
    ) ? 0.28 : 0;

    const woundSeverity = state.viewerAlive ? Math.max(0, 1 - state.viewerHealthFrac) : 1;
    const pulse = 0.8 + 0.2 * Math.sin(performance.now() * 0.006);
    const bleedAlpha =
      (woundSeverity > 0.2 ? (woundSeverity - 0.2) * 0.65 * pulse : 0) +
      (state.viewerBleeding > 0 ? Math.min(0.32, state.viewerBleeding * 0.14) * pulse : 0) +
      hitFlash * 0.55;

    const shadows: string[] = [];
    if (coldAlpha > 0.02) shadows.push(`inset 0 0 90px rgba(110, 175, 235, ${coldAlpha.toFixed(2)})`);
    if (heatAlpha > 0.02) shadows.push(`inset 0 0 90px rgba(240, 145, 55, ${heatAlpha.toFixed(2)})`);
    if (distress > 0.02) shadows.push(`inset 0 0 110px rgba(155, 28, 22, ${distress.toFixed(2)})`);
    if (state.viewerUnderwater) {
      shadows.push("inset 0 0 180px rgba(18, 74, 108, 0.58)");
      if (state.viewerBreathFrac < 0.65) {
        const suffocate = Math.min(0.85, (0.65 - state.viewerBreathFrac) * 1.35 * pulse);
        shadows.push(`inset 0 0 160px rgba(8, 18, 32, ${suffocate.toFixed(2)})`);
      }
    }
    if (bleedAlpha > 0.02) {
      shadows.push(`inset 0 0 130px rgba(175, 16, 12, ${Math.min(0.82, bleedAlpha).toFixed(2)})`);
    }
    this.vignetteEl.style.boxShadow = shadows.join(", ");
    this.vignetteEl.style.background = state.viewerUnderwater ? "rgba(18, 78, 108, 0.24)" : "transparent";

    const monoSat = hed && hed.monotony > 55 ? Math.max(0.45, 1 - (hed.monotony - 55) / 80) : 1;
    const woundDesat = state.viewerAlive ? (woundSeverity > 0.65 ? Math.max(0.4, 1 - (woundSeverity - 0.65) * 1.4) : 1) : 0.25;
    const sat = Math.min(monoSat, woundDesat);
    this.vignetteEl.style.backdropFilter = sat < 0.98 ? `saturate(${sat.toFixed(2)})` : "none";

    // 1b. Lineage transfer / extinction banner
    if (this.bannerEl) {
      if (state.lineageExtinct || !state.viewerAlive) {
        this.bannerEl.textContent = "Your lineage has fallen — reload to begin a new band";
        this.bannerEl.style.opacity = "1";
      } else if (this.bannerMessage && performance.now() < this.bannerUntilMs) {
        this.bannerEl.textContent = this.bannerMessage;
        this.bannerEl.style.opacity = "1";
      } else {
        this.bannerEl.style.opacity = "0";
      }
    }

    // 2. World-projected proto-utterance token badges above speaking hominids
    const rigById = new Map(state.rigs.map((r) => [r.entityId, r]));
    let labelsHtml = "";
    for (const u of state.activeUtterances) {
      const rig = rigById.get(u.speakerId);
      if (!rig || rig.entityId === state.viewerEntityId) continue;
      const proj = projectWorldToScreen(viewProj, rig.x, rig.y + 2.15, rig.z, width, height);
      if (!proj || proj.depth > 34) continue;
      const text = u.tokens.map((t) => TOKEN_LABELS[t] ?? "?").join(" · ");
      labelsHtml += `<div class="utterance-tag" style="left:${proj.sx.toFixed(0)}px;top:${proj.sy.toFixed(0)}px">${text}</div>`;
    }
    this.labelsEl.innerHTML = labelsHtml;

    // 3. Crosshair perceived emotion cue (or corpse status) when looking directly at an entity
    if (crosshairEntityId > 0) {
      const name = state.actorNames[crosshairEntityId] ?? `#${crosshairEntityId}`;
      const rig = rigById.get(crosshairEntityId);
      if (rig && rig.state === ActorState.Dead) {
        this.targetCueEl.textContent = `${name} — Dead`;
      } else {
        const reading = state.perceivedEmotions.find((e) => e.subjectId === crosshairEntityId);
        const emoText = reading ? (EMOTION_LABELS[reading.cue] ?? "") : "";
        this.targetCueEl.textContent = emoText ? `${name} — ${emoText}` : name;
      }
      this.targetCueEl.style.opacity = "1";
    } else {
      this.targetCueEl.style.opacity = "0";
    }

    // 4. Minimal diegetic hands & body-slot strip (no numbers, no bars)
    const leftName = state.viewerSlots[6]?.name ?? "empty";
    const rightName = state.viewerSlots[5]?.name ?? "empty";
    const backSlot = state.viewerSlots[4];
    const torsoSlot = state.viewerSlots[1];
    const wetNote = torsoSlot && torsoSlot.wetness > 100 ? " (soaked)" : "";
    const backNote = backSlot ? ` · Back: ${backSlot.name}` : "";
    this.handsEl.textContent = `L: ${leftName}   |   R: ${rightName}${backNote}${wetNote}`;

    // 5. Optional F3 dev telemetry drawer
    if (this.devVisible) {
      const seasonStr = SEASON_LABELS[state.season as Season] ?? "?";
      const weatherStr = WEATHER_LABELS[state.weather as WeatherKind] ?? "?";
      const effT = mc ? mc.effectiveTempC.toFixed(1) : state.ambientTempC.toFixed(1);
      const shelter = mc ? `${mc.shaded ? "Shade " : ""}${mc.windSheltered ? "Windbreak " : ""}${mc.onBedding ? "Bedding" : ""}` : "";
      const hpPct = Math.round(state.viewerHealthFrac * 100);
      const breathPct = Math.round(state.viewerBreathFrac * 100);
      const bleedStr = state.viewerBleeding > 0.05 ? ` · Bleed ${state.viewerBleeding.toFixed(1)}/s` : "";
      const breathStr = breathPct < 100 ? ` · Breath ${breathPct}%` : "";
      this.devEl.textContent =
        `ACHEULEAN WebGPU · ${fps.toFixed(0)} FPS · ${loadedChunks} chunks\n` +
        `Tick ${state.tick} · ${seasonStr} · ${weatherStr} · ${state.ambientTempC.toFixed(1)}C (eff ${effT}C)\n` +
        `Shelter: ${shelter || "exposed"} · Entities: ${state.rigs.length}\n` +
        `Viewer #${state.viewerEntityId} (${state.actorNames[state.viewerEntityId] ?? "?"}) · HP ${hpPct}%${bleedStr}${breathStr}`;
    }
  }
}
