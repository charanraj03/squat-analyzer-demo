"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import {
  GUIDE_POSE_CONNECTIONS,
  idealBottomSquatLandmarks,
  idealStandingSquatLandmarks,
  lerpLandmarks,
  mistakeDemoLandmarks,
  type GuideLm,
} from "@/lib/squatGuideModels";

const STATIC_IDEAL_BOTTOM = idealBottomSquatLandmarks();

const IDEAL_DEMO_KNEE = 90;
const IDEAL_DEMO_TORSO = 15;

function norm(lmk: GuideLm, w: number, h: number) {
  return { x: lmk.x * w, y: lmk.y * h };
}

function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  landmarks: GuideLm[],
  cw: number,
  ch: number,
  lineColor: string,
  jointFill: string,
  jointStroke: string
) {
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(2, Math.min(cw, ch) * 0.004);

  for (const { start, end } of GUIDE_POSE_CONNECTIONS) {
    const a = landmarks[start];
    const b = landmarks[end];
    if (!a || !b) continue;
    if ((a.visibility ?? 1) < 0.05 || (b.visibility ?? 1) < 0.05) continue;
    const pa = norm(a, cw, ch);
    const pb = norm(b, cw, ch);
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.strokeStyle = lineColor;
    ctx.stroke();
  }

  const jr = Math.max(3, Math.min(cw, ch) * 0.006);
  for (let i = 0; i < landmarks.length; i++) {
    const p = landmarks[i];
    if (!p || (p.visibility ?? 1) < 0.05) continue;
    const { x, y } = norm(p, cw, ch);
    ctx.beginPath();
    ctx.arc(x, y, jr, 0, Math.PI * 2);
    ctx.fillStyle = jointFill;
    ctx.strokeStyle = jointStroke;
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawFemur(ctx: CanvasRenderingContext2D, lm: GuideLm[], cw: number, ch: number, color: string, width = 5) {
  const hip = norm(lm[24], cw, ch);
  const knee = norm(lm[26], cw, ch);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(hip.x, hip.y);
  ctx.lineTo(knee.x, knee.y);
  ctx.stroke();
  ctx.restore();
}

function drawTorsoLine(ctx: CanvasRenderingContext2D, lm: GuideLm[], cw: number, ch: number, color: string, width = 4) {
  const sh = norm(lm[12], cw, ch);
  const hip = norm(lm[24], cw, ch);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(sh.x, sh.y);
  ctx.lineTo(hip.x, hip.y);
  ctx.stroke();
  ctx.restore();
}

function paintGuideFrame(
  canvas: HTMLCanvasElement,
  landmarks: GuideLm[],
  pauseHighlight: boolean
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const w = 320;
  const h = 420;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "rgba(2, 8, 12, 0.92)";
  ctx.fillRect(0, 0, w, h);

  drawSkeleton(ctx, landmarks, w, h, "rgba(34, 211, 153, 0.95)", "rgba(16, 185, 129, 0.95)", "rgba(56, 189, 248, 0.9)");

  const femurColor = pauseHighlight ? "#fbbf24" : "#22c55e";
  drawFemur(ctx, landmarks, w, h, femurColor, pauseHighlight ? 6 : 4);
  drawTorsoLine(ctx, landmarks, w, h, pauseHighlight ? "#fbbf24" : "#38bdf8", pauseHighlight ? 5 : 3);

  if (pauseHighlight) {
    ctx.save();
    ctx.font = "bold 12px system-ui, sans-serif";
    ctx.fillStyle = "#fef3c7";
    const k = norm(landmarks[26], w, h);
    ctx.fillText(`Knee: ~${IDEAL_DEMO_KNEE}° (ideal)`, k.x + 8, k.y - 6);
    const s = norm(landmarks[12], w, h);
    ctx.fillText(`Back: ~${IDEAL_DEMO_TORSO}° lean`, s.x + 8, s.y - 10);
    ctx.fillStyle = "#a7f3d0";
    ctx.font = "11px system-ui";
    ctx.fillText("Vertical reference: stack ear–hip–ankle", 10, 22);
    ctx.restore();
  }
}

function IdealDemoCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  const stand = useMemo(() => idealStandingSquatLandmarks(), []);
  const bottom = useMemo(() => idealBottomSquatLandmarks(), []);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let raf = 0;
    let start: number | null = null;
    let lastPause: boolean | null = null;

    const loop = (ts: number) => {
      if (start == null) start = ts;
      const elapsed = (ts - start) / 1000;
      const cycle = 6;
      const u = (elapsed % cycle) / cycle;
      let t = 0;
      let pause = false;
      if (u < 0.35) t = u / 0.35;
      else if (u < 0.55) {
        t = 1;
        pause = true;
      } else if (u < 0.9) t = 1 - (u - 0.55) / 0.35;
      else t = 0;

      const lm = lerpLandmarks(stand, bottom, t);
      paintGuideFrame(c, lm, pause);
      if (lastPause !== pause) {
        lastPause = pause;
        setPaused(pause);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [stand, bottom]);

  return (
    <canvas
      ref={ref}
      className="rounded-2xl border border-emerald-700/50 w-full max-w-[320px] mx-auto"
      aria-label={paused ? "Ideal squat paused at deepest point" : "Ideal squat animation"}
    />
  );
}

function MistakeCard({ title, desc, kind }: { title: string; desc: string; kind: "butt_wink" | "knee_cave" | "heel_lift" }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const lm = useMemo(() => mistakeDemoLandmarks(kind), [kind]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = 260;
    const h = 300;
    c.width = w * dpr;
    c.height = h * dpr;
    c.style.width = "100%";
    c.style.maxWidth = `${w}px`;
    c.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "rgba(15, 23, 42, 0.95)";
    ctx.fillRect(0, 0, w, h);
    drawSkeleton(ctx, lm, w, h, "rgba(248, 113, 113, 0.85)", "rgba(252, 165, 165, 0.9)", "rgba(251, 191, 36, 0.85)");
  }, [lm]);

  return (
    <div className="rounded-2xl border border-slate-700 bg-slate-950/80 p-3 flex flex-col items-center">
      <canvas ref={ref} className="rounded-xl mb-2" />
      <h4 className="font-bold text-amber-200 text-sm text-center">{title}</h4>
      <p className="text-xs text-slate-400 text-center mt-1 leading-snug">{desc}</p>
    </div>
  );
}

export function SquatGuideSection() {
  return (
    <div className="space-y-10 text-white">
      <div className="flex items-center gap-2 text-emerald-300">
        <BookOpen className="w-6 h-6" />
        <span className="text-xs font-black uppercase tracking-widest">Squat Guide</span>
      </div>

      <section>
        <h2 className="text-xl font-black text-white mb-1">1. Proper Form Demo</h2>
        <p className="text-sm text-slate-400 mb-4 max-w-2xl">
          Animated reference: descend into a deep squat with about <strong className="text-emerald-300">{IDEAL_DEMO_KNEE}°</strong> knee flexion
          and roughly <strong className="text-emerald-300">{IDEAL_DEMO_TORSO}°</strong> forward torso (high‑bar style). The motion pauses at the deepest
          point so you can read the joint labels.
        </p>
        <IdealDemoCanvas />
        <p className="text-center text-xs text-slate-500 mt-2">Gold highlights at the bottom = knee + torso cues</p>
      </section>

      <section>
        <h2 className="text-xl font-black text-white mb-3">Common mistakes</h2>
        <p className="text-sm text-slate-400 mb-4">Quick visual patterns to avoid when filming your side view.</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <MistakeCard
            title="Butt wink"
            desc="Posterior pelvic tilt at the bottom — lumbar rounds under load."
            kind="butt_wink"
          />
          <MistakeCard
            title="Knee cave"
            desc="Valgus collapse — knees track inward instead of over the mid-foot."
            kind="knee_cave"
          />
          <MistakeCard
            title="Heel lift"
            desc="Weight shifts forward — loses a stable tripod through the foot."
            kind="heel_lift"
          />
        </div>
      </section>
    </div>
  );
}

export function FormComparisonPanels({
  userLandmarks,
  userKneeDeg,
  userTorsoDeg,
  scaledUserLandmarks,
}: {
  userLandmarks: GuideLm[] | null;
  userKneeDeg: number;
  userTorsoDeg: number;
  scaledUserLandmarks: GuideLm[] | null;
}) {
  const idealRef = useRef<HTMLCanvasElement>(null);
  const userRef = useRef<HTMLCanvasElement>(null);
  const userDraw = scaledUserLandmarks && userLandmarks ? scaledUserLandmarks : userLandmarks;

  useEffect(() => {
    const idealLm = STATIC_IDEAL_BOTTOM.map((p) => ({ ...p }));
    const userLm = userDraw ? userDraw.map((p) => ({ ...p })) : null;

    const paint = (canvas: HTMLCanvasElement | null, lm: GuideLm[] | null, side: "ideal" | "user") => {
      if (!canvas || !lm) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      const w = 280;
      const h = 360;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = "100%";
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "rgba(2, 6, 12, 0.94)";
      ctx.fillRect(0, 0, w, h);

      const line = side === "ideal" ? "rgba(52, 211, 153, 0.95)" : "rgba(56, 189, 248, 0.9)";
      const fill = side === "ideal" ? "rgba(16, 185, 129, 0.95)" : "rgba(125, 211, 252, 0.95)";
      drawSkeleton(ctx, lm, w, h, line, fill, "rgba(148, 163, 184, 0.85)");

      const kneeDeg = side === "ideal" ? IDEAL_DEMO_KNEE : userKneeDeg;
      const torsoDeg = side === "ideal" ? IDEAL_DEMO_TORSO : userTorsoDeg;
      const kneeOk = side === "ideal" ? true : userKneeDeg <= IDEAL_DEMO_KNEE + 5;
      const torsoOk = side === "ideal" ? true : userTorsoDeg <= IDEAL_DEMO_TORSO + 8;
      drawFemur(ctx, lm, w, h, kneeOk ? "#22c55e" : "#ef4444", 5);
      drawTorsoLine(ctx, lm, w, h, torsoOk ? "#22c55e" : "#ef4444", 4);

      ctx.save();
      ctx.font = "bold 11px system-ui,sans-serif";
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(`Knee: ${kneeDeg.toFixed(0)}°`, 10, 20);
      ctx.fillText(`Back: ${torsoDeg.toFixed(0)}°`, 10, 36);
      ctx.restore();
    };
    paint(idealRef.current, idealLm, "ideal");
    paint(userRef.current, userLm, "user");
  }, [userDraw, userKneeDeg, userTorsoDeg]);

  const kneeDiff = userKneeDeg - IDEAL_DEMO_KNEE;
  const torsoDiff = userTorsoDeg - IDEAL_DEMO_TORSO;

  let callout = "";
  if (kneeDiff > 0.5) callout += `You were about ${kneeDiff.toFixed(0)}° shallower than the ${IDEAL_DEMO_KNEE}° demo depth. `;
  else if (kneeDiff < -0.5) callout += `You were about ${Math.abs(kneeDiff).toFixed(0)}° deeper than the ${IDEAL_DEMO_KNEE}° reference. `;
  else callout += `Depth is close to the ${IDEAL_DEMO_KNEE}° textbook bottom. `;

  if (torsoDiff > 0.5) callout += `Your back lean is about ${torsoDiff.toFixed(0)}° further forward than the ${IDEAL_DEMO_TORSO}° reference.`;
  else if (torsoDiff < -0.5)
    callout += `Your torso is about ${Math.abs(torsoDiff).toFixed(0)}° more upright than the ${IDEAL_DEMO_TORSO}° demo (often fine if balance is good).`;
  else callout += `Torso angle is close to the ${IDEAL_DEMO_TORSO}° demo.`;

  return (
    <div className="mt-6 rounded-3xl border border-cyan-800/50 bg-slate-950/70 p-5">
      <h2 className="text-xl font-black text-white mb-1">2. Your performance analysis</h2>
      <p className="text-sm text-slate-400 mb-4">Side‑by‑side at the deepest knee angle from your last clip (user pose scaled to match the ideal model).</p>

      {!userLandmarks && <p className="text-amber-200 text-sm">No pose snapshot was captured — try a clearer side view next time.</p>}

      {userLandmarks && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
            <div>
              <h3 className="text-center text-sm font-bold text-emerald-300 mb-2">Ideal model (bottom)</h3>
              <canvas ref={idealRef} className="w-full rounded-2xl border border-emerald-800/60" />
            </div>
            <div>
              <h3 className="text-center text-sm font-bold text-sky-300 mb-2">Your deepest frame</h3>
              <canvas ref={userRef} className="w-full rounded-2xl border border-sky-800/60" />
            </div>
          </div>
          <p className="mt-4 text-sm text-slate-200 bg-slate-900/80 border border-slate-700 rounded-xl px-4 py-3 leading-relaxed">{callout}</p>
          <p className="text-xs text-slate-500 mt-2">
            Green femur / torso lines = on or better than the reference; red = further from the ideal demo on that metric.
          </p>
        </>
      )}
    </div>
  );
}

export { IDEAL_DEMO_KNEE, IDEAL_DEMO_TORSO };
