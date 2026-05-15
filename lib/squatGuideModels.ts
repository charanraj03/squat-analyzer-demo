import poseConnections from "./poseConnections.json";

export type GuideLm = { x: number; y: number; z?: number; visibility?: number };

export const GUIDE_POSE_CONNECTIONS = poseConnections as readonly { start: number; end: number }[];

const V = (x: number, y: number, vis = 1): GuideLm => ({ x, y, z: 0, visibility: vis });

function blankLm(): GuideLm[] {
  return Array.from({ length: 33 }, () => V(0.5, 0.5, 0));
}

/** Circle–circle intersection; picks solution with larger x (forward knee in side view). */
function kneeFromHipAnkle(hip: GuideLm, ankle: GuideLm, d1: number, d2: number): GuideLm {
  const dx = ankle.x - hip.x;
  const dy = ankle.y - hip.y;
  const d = Math.hypot(dx, dy) || 1e-6;
  if (d > d1 + d2 || d < Math.abs(d1 - d2)) return V((hip.x + ankle.x) / 2, (hip.y + ankle.y) / 2);
  const a = (d1 * d1 - d2 * d2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, d1 * d1 - a * a));
  const mx = hip.x + (a * dx) / d;
  const my = hip.y + (a * dy) / d;
  const rx = (-dy / d) * h;
  const ry = (dx / d) * h;
  const k1 = V(mx + rx, my + ry);
  const k2 = V(mx - rx, my - ry);
  return k1.x >= k2.x ? k1 : k2;
}

/** Shoulder position so torso angle (shoulder–hip vs vertical) ≈ `torsoDeg` (degrees). */
function shoulderForTorso(hip: GuideLm, torsoDeg: number, torsoLen: number): GuideLm {
  const rad = (torsoDeg * Math.PI) / 180;
  const shoulderX = hip.x - Math.sin(rad) * torsoLen;
  const shoulderY = hip.y - Math.cos(rad) * torsoLen;
  return V(shoulderX, shoulderY);
}

function propagateUpperBody(lm: GuideLm[], shoulderR: GuideLm, hipR: GuideLm, hipL: GuideLm) {
  lm[12] = { ...shoulderR };
  lm[11] = V(shoulderR.x - 0.04, shoulderR.y + 0.01);
  lm[24] = { ...hipR };
  lm[23] = { ...hipL };
  lm[0] = V((lm[11].x + lm[12].x) / 2, shoulderR.y - 0.12);
  lm[7] = V(lm[0].x - 0.02, lm[0].y + 0.04);
  lm[8] = V(lm[0].x + 0.02, lm[0].y + 0.04);
  lm[9] = V(lm[0].x, lm[0].y + 0.02);
  lm[10] = V(lm[0].x + 0.01, lm[0].y + 0.03);
  lm[13] = V(lm[11].x - 0.02, lm[11].y + 0.08);
  lm[14] = V(lm[12].x + 0.02, lm[12].y + 0.08);
  lm[15] = V(lm[13].x - 0.01, lm[13].y + 0.1);
  lm[16] = V(lm[14].x + 0.01, lm[14].y + 0.1);
  lm[17] = V(lm[15].x, lm[15].y + 0.02);
  lm[18] = V(lm[16].x, lm[16].y + 0.02);
  lm[19] = V(lm[15].x - 0.01, lm[15].y + 0.02);
  lm[20] = V(lm[16].x + 0.01, lm[16].y + 0.02);
  lm[21] = V(lm[15].x, lm[15].y + 0.03);
  lm[22] = V(lm[16].x, lm[16].y + 0.03);
}

function propagateLegs(
  lm: GuideLm[],
  hipL: GuideLm,
  hipR: GuideLm,
  kneeL: GuideLm,
  kneeR: GuideLm,
  ankL: GuideLm,
  ankR: GuideLm
) {
  lm[23] = { ...hipL };
  lm[24] = { ...hipR };
  lm[25] = { ...kneeL };
  lm[26] = { ...kneeR };
  lm[27] = { ...ankL };
  lm[28] = { ...ankR };
  lm[29] = V(ankL.x - 0.02, ankL.y + 0.02);
  lm[30] = V(ankR.x + 0.02, ankR.y + 0.02);
  lm[31] = V(ankL.x - 0.03, ankL.y + 0.04);
  lm[32] = V(ankR.x + 0.04, ankR.y + 0.04);
}

/** Ideal bottom: ~90° right knee, ~15° torso (spec). */
export function idealBottomSquatLandmarks(): GuideLm[] {
  const lm = blankLm();
  const hipR = V(0.48, 0.56);
  const ankleR = V(0.58, 0.93);
  const kneeR = kneeFromHipAnkle(hipR, ankleR, 0.22, 0.2);
  const shoulderR = shoulderForTorso(hipR, 15, 0.26);
  const hipL = V(hipR.x - 0.06, hipR.y + 0.02);
  const kneeL = V(kneeR.x - 0.06, kneeR.y + 0.015);
  const ankleL = V(ankleR.x - 0.06, ankleR.y);
  propagateLegs(lm, hipL, hipR, kneeL, kneeR, ankleL, ankleR);
  propagateUpperBody(lm, shoulderR, hipR, hipL);
  return lm;
}

/** Upright start position for demo loop. */
export function idealStandingSquatLandmarks(): GuideLm[] {
  const lm = blankLm();
  const hipR = V(0.5, 0.5);
  const kneeR = V(0.52, 0.72);
  const ankleR = V(0.54, 0.93);
  const shoulderR = shoulderForTorso(hipR, 4, 0.26);
  const hipL = V(hipR.x - 0.06, hipR.y + 0.01);
  const kneeL = V(kneeR.x - 0.06, kneeR.y + 0.01);
  const ankleL = V(ankleR.x - 0.06, ankleR.y);
  propagateLegs(lm, hipL, hipR, kneeL, kneeR, ankleL, ankleR);
  propagateUpperBody(lm, shoulderR, hipR, hipL);
  return lm;
}

export function lerpLandmarks(a: GuideLm[], b: GuideLm[], t: number): GuideLm[] {
  return a.map((pa, i) => {
    const pb = b[i];
    return V(pa.x + (pb.x - pa.x) * t, pa.y + (pb.y - pa.y) * t, Math.min(pa.visibility ?? 1, pb.visibility ?? 1));
  });
}

const BODY_IDX = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 0, 7, 8];

function bboxOf(lm: GuideLm[], indices = BODY_IDX) {
  let minX = 1,
    minY = 1,
    maxX = 0,
    maxY = 0;
  let any = false;
  for (const i of indices) {
    const p = lm[i];
    if (!p || (p.visibility ?? 1) < 0.05) continue;
    any = true;
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  if (!any) return { minX: 0.4, minY: 0.4, maxX: 0.6, maxY: 0.9, cx: 0.5, cy: 0.65, w: 0.2, h: 0.5 };
  return { minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: Math.max(maxX - minX, 0.08), h: Math.max(maxY - minY, 0.12) };
}

/** Uniform scale + translate so user's body box matches ideal's (fair comparison). */
export function scaleAlignUserToIdeal(user: GuideLm[], ideal: GuideLm[]): GuideLm[] {
  const bu = bboxOf(user);
  const bi = bboxOf(ideal);
  const su = Math.max(bu.w, bu.h);
  const si = Math.max(bi.w, bi.h);
  const scale = (si / su) * 0.92;
  return user.map((p) =>
    V(bi.cx + (p.x - bu.cx) * scale, bi.cy + (p.y - bu.cy) * scale, p.visibility ?? 1)
  );
}

export type MistakeKind = "butt_wink" | "knee_cave" | "heel_lift";

export function mistakeDemoLandmarks(kind: MistakeKind): GuideLm[] {
  const base = idealBottomSquatLandmarks();
  const out = base.map((p) => ({ ...p }));
  if (kind === "butt_wink") {
    out[24] = V(out[24].x + 0.02, out[24].y - 0.04);
    out[23] = V(out[23].x - 0.01, out[23].y - 0.03);
    out[12] = V(out[12].x + 0.02, out[12].y + 0.02);
  } else if (kind === "knee_cave") {
    out[26] = V(out[26].x - 0.05, out[26].y + 0.01);
    out[25] = V(out[25].x + 0.03, out[25].y + 0.01);
  } else {
    out[30] = V(out[30].x, out[30].y - 0.05);
    out[28] = V(out[28].x, out[28].y - 0.04);
    out[32] = V(out[32].x, out[32].y + 0.01);
  }
  return out;
}
