"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Trophy,
  History,
  Upload,
  LogOut,
  Loader,
  Plus,
  ExternalLink,
  AlertTriangle,
  Sparkles,
  BookOpen,
  Activity,
} from "lucide-react";
import { FormComparisonPanels, SquatGuideSection } from "@/components/SquatGuideSection";
import { idealBottomSquatLandmarks, scaleAlignUserToIdeal, type GuideLm } from "@/lib/squatGuideModels";
import { auth, db, googleProvider, storage } from "@/lib/firebase";
import {
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User,
} from "firebase/auth";
import {
  collection,
  addDoc,
  doc,
  updateDoc,
  query,
  where,
  getDocs,
  orderBy,
  limit,
  serverTimestamp,
} from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";

// --- Squat thresholds (right leg: hip 24, knee 26, ankle 28) ---
const DEPTH_THRESHOLD_DEG = 100;
const STANDING_THRESHOLD_DEG = 160;
const IDEAL_KNEE_MIN = 80;
const IDEAL_KNEE_MAX = 90;
const IDEAL_TORSO_MAX_DEG = 20;
const IDEAL_HEAD_MAX_DEG = 20;

const COLOR_BY_LEVEL = {
  EXCELLENT: "#00FF88",
  GOOD: "#00A3FF",
  "CORRECTION REQUIRED": "#FF3E3E",
  UNKNOWN: "#999",
} as const;

// ----- Geometry -----
function normLandmark(
  lmk: { x: number; y: number; visibility?: number },
  w: number,
  h: number
) {
  return { x: lmk.x * w, y: lmk.y * h, v: lmk.visibility ?? 1 };
}

function angleAtB(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) {
  const l1 = Math.hypot(a.x - b.x, a.y - b.y);
  const l2 = Math.hypot(c.x - b.x, c.y - b.y);
  const l3 = Math.hypot(a.x - c.x, a.y - c.y);
  if (l1 === 0 || l2 === 0) return 180;
  let cos = (l1 * l1 + l2 * l2 - l3 * l3) / (2 * l1 * l2);
  cos = Math.max(-1, Math.min(1, cos));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Torso: shoulder–hip vector vs vertical (0 = upright). */
function torsoAngleFromVertical(shoulder: { x: number; y: number }, hip: { x: number; y: number }) {
  const dx = hip.x - shoulder.x;
  const dy = hip.y - shoulder.y;
  const mag = Math.hypot(dx, dy);
  if (mag === 0) return 0;
  let cosTheta = -dy / mag;
  cosTheta = Math.max(-1, Math.min(1, cosTheta));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

/** Head: ear–shoulder vs vertical. */
function headNeckAngleFromVertical(ear: { x: number; y: number }, shoulder: { x: number; y: number }) {
  const dx = shoulder.x - ear.x;
  const dy = shoulder.y - ear.y;
  const mag = Math.hypot(dx, dy);
  if (mag === 0) return 0;
  let cosTheta = -dy / mag;
  cosTheta = Math.max(-1, Math.min(1, cosTheta));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

/** Arms: shoulder→wrist vs vertical (balance / reach). */
function armReachAngleFromVertical(shoulder: { x: number; y: number }, wrist: { x: number; y: number }) {
  const dx = wrist.x - shoulder.x;
  const dy = wrist.y - shoulder.y;
  const mag = Math.hypot(dx, dy);
  if (mag === 0) return 0;
  let cosTheta = -dy / mag;
  cosTheta = Math.max(-1, Math.min(1, cosTheta));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

function calcHeelLift(
  heel: { x: number; y: number },
  toe: { x: number; y: number }
) {
  return heel.y + 0.02 * (toe.y || 1) < toe.y;
}

// ----- Types -----
type SummaryRow = {
  metric: string;
  yourAvg: string;
  idealRange: string;
  suggestion: string;
};

type RepSample = {
  kneeDeg: number;
  torsoDeg: number;
  headDeg: number;
  handsDeg: number;
  heelLift: boolean;
};

type WorkoutSession = {
  id: string;
  createdAt: string;
  score: number;
  repCount: number;
  averageKneeAngle: number;
  videoUrl: string;
  summaryTable: SummaryRow[];
  risks: string[];
  encouragement: string | null;
  userDisplayName: string;
};

type FrameDiag = {
  kneeDeg: number;
  torsoDeg: number;
  headDeg: number;
  handsDeg: number;
  heelLift: boolean;
};

function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  landmarks: { x: number; y: number; visibility?: number }[],
  cw: number,
  ch: number,
  connections: readonly { start: number; end: number }[]
) {
  const lineColor = "rgba(0, 255, 136, 0.92)";
  const jointFill = "rgba(0, 255, 136, 0.95)";
  const jointStroke = "rgba(0, 163, 255, 0.9)";

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(2, Math.min(cw, ch) * 0.004);

  for (const { start, end } of connections) {
    const a = landmarks[start];
    const b = landmarks[end];
    if (!a || !b) continue;
    if ((a.visibility ?? 1) < 0.25 || (b.visibility ?? 1) < 0.25) continue;
    const pa = normLandmark(a, cw, ch);
    const pb = normLandmark(b, cw, ch);
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.strokeStyle = lineColor;
    ctx.stroke();
  }

  const jointRadius = Math.max(3, Math.min(cw, ch) * 0.006);
  for (let i = 0; i < landmarks.length; i++) {
    const p = landmarks[i];
    if (!p || (p.visibility ?? 1) < 0.25) continue;
    const { x, y } = normLandmark(p, cw, ch);
    ctx.beginPath();
    ctx.arc(x, y, jointRadius, 0, Math.PI * 2);
    ctx.fillStyle = jointFill;
    ctx.strokeStyle = jointStroke;
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

const DEPTH_COACHING_TIPS = [
  "Drive your knees out.",
  "Sit back into a chair.",
  "Spread the floor with your feet.",
] as const;

const BACK_COACHING_TIPS = [
  "Imagine a string pulling your head to the ceiling.",
  "Keep your chest proud.",
  "Engage your lats as if snapping a bar over your back.",
  "Maintain a neutral spine.",
] as const;

const HEAD_COACHING_TIPS = [
  "Pick a spot on the wall and keep your eyes there.",
  "Pack your chin.",
  "Keep head neutral — stack ears over shoulders.",
] as const;

/** Deterministic coaching line from metric + measured value (stable across re-renders). */
function getCoachingTip(metric: "depth" | "back" | "head", value: number): string {
  const pools = { depth: DEPTH_COACHING_TIPS, back: BACK_COACHING_TIPS, head: HEAD_COACHING_TIPS }[metric];
  const idx = Math.abs(Math.floor(value * 1000 + metric.length * 17)) % pools.length;
  return pools[idx];
}

function buildSummaryRows(reps: RepSample[]): SummaryRow[] {
  if (!reps.length) return [];

  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const knee = avg(reps.map((r) => r.kneeDeg));
  const torso = avg(reps.map((r) => r.torsoDeg));
  const head = avg(reps.map((r) => r.headDeg));
  const hands = avg(reps.map((r) => r.handsDeg));

  let kneeSuggestion: string;
  if (knee >= IDEAL_KNEE_MIN && knee <= IDEAL_KNEE_MAX) {
    kneeSuggestion = `Perfect depth! ${getCoachingTip("depth", knee)}`;
  } else if (knee > IDEAL_KNEE_MAX) {
    kneeSuggestion = `Go lower — ${getCoachingTip("depth", knee)}`;
  } else {
    kneeSuggestion = `Too deep — keep tension. ${getCoachingTip("depth", knee)}`;
  }

  let torsoSuggestion: string;
  if (torso <= IDEAL_TORSO_MAX_DEG) {
    torsoSuggestion = `Torso looks controlled. ${getCoachingTip("back", torso)}`;
  } else {
    torsoSuggestion = `${getCoachingTip("back", torso)}`;
  }

  let headSuggestion: string;
  if (head <= IDEAL_HEAD_MAX_DEG) {
    headSuggestion = `Head position looks neutral. ${getCoachingTip("head", head)}`;
  } else {
    headSuggestion = `${getCoachingTip("head", head)}`;
  }

  const handsSuggestion =
    hands >= 8 && hands <= 40
      ? "Arms positioned well for balance."
      : hands > 40
        ? "Shorten reach slightly — stack shoulders over hips for balance."
        : "Reach arms slightly forward for counterbalance without rounding the upper back.";

  return [
    {
      metric: "Knee depth",
      yourAvg: `${knee.toFixed(1)}°`,
      idealRange: `${IDEAL_KNEE_MIN}°–${IDEAL_KNEE_MAX}°`,
      suggestion: kneeSuggestion,
    },
    {
      metric: "Back / torso",
      yourAvg: `${torso.toFixed(1)}° off vertical`,
      idealRange: `≤${IDEAL_TORSO_MAX_DEG}° (shoulder–hip vs vertical)`,
      suggestion: torsoSuggestion,
    },
    {
      metric: "Head / chin",
      yourAvg: `${head.toFixed(1)}° off vertical`,
      idealRange: `≤${IDEAL_HEAD_MAX_DEG}° (ear–shoulder alignment)`,
      suggestion: headSuggestion,
    },
    {
      metric: "Hands / balance",
      yourAvg: `${hands.toFixed(1)}° (shoulder–wrist vs vertical)`,
      idealRange: "8°–40° (light counter-reach)",
      suggestion: handsSuggestion,
    },
  ];
}

/** Degrees outside the ideal knee band [80°, 90°] (0 if inside). */
function kneeDegreesOutsideIdealBand(kneeDeg: number): number {
  if (kneeDeg >= IDEAL_KNEE_MIN && kneeDeg <= IDEAL_KNEE_MAX) return 0;
  if (kneeDeg < IDEAL_KNEE_MIN) return IDEAL_KNEE_MIN - kneeDeg;
  return kneeDeg - IDEAL_KNEE_MAX;
}

/** Fairness-calibrated score: base 100, gentle knee deductions, back penalty only past 35°, rep consistency bonus. */
function computeCalibratedScore(reps: RepSample[]): number {
  if (!reps.length) return 0;

  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const kneeAvg = avg(reps.map((r) => r.kneeDeg));
  const torsoAvg = avg(reps.map((r) => r.torsoDeg));

  let score = 100;

  const kneeOff = kneeDegreesOutsideIdealBand(kneeAvg);
  score -= kneeOff * 1.5;

  if (torsoAvg > 35) {
    score -= 10;
  }

  const n = reps.length;
  if (n > 3) {
    const knees = reps.map((r) => r.kneeDeg);
    const mean = knees.reduce((a, b) => a + b, 0) / n;
    const variance = knees.reduce((s, k) => s + (k - mean) ** 2, 0) / n;
    const std = Math.sqrt(variance);
    if (std <= 8) {
      score += 10;
    }
  }

  let rounded = Math.round(Math.min(100, Math.max(0, score)));
  if (n > 0 && rounded > 0 && rounded < 60 && kneeAvg <= 115 && torsoAvg <= 40) {
    rounded = Math.min(72, Math.max(60, rounded + 12));
  }
  return rounded;
}

function buildRisksAndCompliment(reps: RepSample[], rows: SummaryRow[], score: number) {
  const risks: string[] = [];
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const knee = avg(reps.map((r) => r.kneeDeg));
  const torso = avg(reps.map((r) => r.torsoDeg));
  const head = avg(reps.map((r) => r.headDeg));
  const heelRate = reps.filter((r) => r.heelLift).length / Math.max(1, reps.length);

  if (torso > 32) {
    risks.push("Excessive forward lean can overload the lumbar spine and shift load onto passive tissues.");
  }
  if (knee > 105) {
    risks.push("Shallow squatting limits knee and hip adaptation and may encourage compensations at the ankles.");
  }
  if (knee < 72) {
    risks.push("Very deep flexion under load can increase demand on the hip and knee joints if mobility is limited.");
  }
  if (head > 30) {
    risks.push("A flexed neck often couples with upper-back rounding, increasing neck and shoulder strain.");
  }
  if (heelRate > 0.4) {
    risks.push("Heel lift shifts center of mass forward and can increase patellar tendon and anterior knee stress.");
  }

  let encouragement: string | null = null;
  if (score >= 82 && risks.length === 0) {
    encouragement =
      "Excellent mobility and core stability — depth, torso, and head control look competition-ready.";
  } else if (score >= 72 && risks.length <= 1) {
    encouragement = "Strong session: your pattern shows solid mechanics with only minor refinements.";
  }

  return { risks, encouragement };
}

function analyzeFrame(landmarks: { x: number; y: number; visibility?: number }[], w: number, h: number): FrameDiag | null {
  const hipR = normLandmark(landmarks[24], w, h);
  const kneeR = normLandmark(landmarks[26], w, h);
  const ankleR = normLandmark(landmarks[28], w, h);
  if (hipR.v < 0.2 || kneeR.v < 0.2 || ankleR.v < 0.2) return null;

  const shoulderR = normLandmark(landmarks[12], w, h);
  const wristR = normLandmark(landmarks[16], w, h);
  const earR = normLandmark(landmarks[8], w, h);

  const kneeDeg = angleAtB(hipR, kneeR, ankleR);
  const torsoDeg = torsoAngleFromVertical(
    { x: shoulderR.x, y: shoulderR.y },
    { x: hipR.x, y: hipR.y }
  );
  const headDeg = headNeckAngleFromVertical(
    { x: earR.x, y: earR.y },
    { x: shoulderR.x, y: shoulderR.y }
  );
  const handsDeg = armReachAngleFromVertical(
    { x: shoulderR.x, y: shoulderR.y },
    { x: wristR.x, y: wristR.y }
  );

  const heel = normLandmark(landmarks[30], w, h);
  const toe = normLandmark(landmarks[32], w, h);
  const heelLift = calcHeelLift(heel, toe);

  return { kneeDeg, torsoDeg, headDeg, handsDeg, heelLift };
}

export default function SquatAnalyzer() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rafRef = useRef<number | null>(null);

  const poseLandmarkerRef = useRef<import("@mediapipe/tasks-vision").PoseLandmarker | null>(null);
  const poseConnectionsRef = useRef<readonly { start: number; end: number }[] | null>(null);
  const disposeLandmarkerRef = useRef<(() => void) | null>(null);
  const analysisStartedRef = useRef(false);
  const videoFileRef = useRef<File | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [loadingAI, setLoadingAI] = useState(true);

  const [history, setHistory] = useState<WorkoutSession[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [videoObjectUrl, setVideoObjectUrl] = useState<string | null>(null);
  const [videoAspect, setVideoAspect] = useState<number>(16 / 9);

  const [analyzing, setAnalyzing] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isFinished, setIsFinished] = useState(false);

  const [repCount, setRepCount] = useState(0);
  const completedRepsRef = useRef<RepSample[]>([]);

  const [feedbackMain, setFeedbackMain] = useState("Upload a side-view squat clip to begin.");
  const [liveDiag, setLiveDiag] = useState<FrameDiag | null>(null);

  const [doneScore, setDoneScore] = useState(0);
  const [doneSummary, setDoneSummary] = useState<SummaryRow[]>([]);
  const [doneRisks, setDoneRisks] = useState<string[]>([]);
  const [doneEncouragement, setDoneEncouragement] = useState<string | null>(null);
  const [doneVideoUrl, setDoneVideoUrl] = useState<string | null>(null);

  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [videoUploadStatus, setVideoUploadStatus] = useState<"idle" | "uploading" | "done" | "error">("idle");
  const saveWorkoutInFlightRef = useRef(false);
  const lastPersistPayloadRef = useRef<{ file: File | null; reps: RepSample[] } | null>(null);
  const savedWorkoutDocIdRef = useRef<string | null>(null);

  const [historyDetail, setHistoryDetail] = useState<WorkoutSession | null>(null);

  type MainTab = "analyze" | "history" | "guide";
  const [mainTab, setMainTab] = useState<MainTab>("analyze");
  const [comparisonMode, setComparisonMode] = useState(false);
  const [comparisonUserLandmarks, setComparisonUserLandmarks] = useState<GuideLm[] | null>(null);
  const [comparisonUserDiag, setComparisonUserDiag] = useState<FrameDiag | null>(null);

  const globalMinKneeRef = useRef(400);
  const globalDeepestLmRef = useRef<GuideLm[] | null>(null);
  const globalDeepestDiagRef = useRef<FrameDiag | null>(null);

  const scaledComparisonUser = useMemo(() => {
    if (!comparisonUserLandmarks) return null;
    return scaleAlignUserToIdeal(comparisonUserLandmarks, idealBottomSquatLandmarks());
  }, [comparisonUserLandmarks]);

  const repFsmRef = useRef({
    phase: "standing" as "standing" | "squatting",
    depthReached: false,
    bestSample: null as RepSample | null,
  });

  const resetLocalSession = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (videoObjectUrl) {
      URL.revokeObjectURL(videoObjectUrl);
      setVideoObjectUrl(null);
    }
    setAnalyzing(false);
    setIsProcessing(false);
    setIsFinished(false);
    setRepCount(0);
    completedRepsRef.current = [];
    repFsmRef.current = { phase: "standing", depthReached: false, bestSample: null };
    setLiveDiag(null);
    setFeedbackMain("Upload a side-view squat clip to begin.");
    setDoneScore(0);
    setDoneSummary([]);
    setDoneRisks([]);
    setDoneEncouragement(null);
    setDoneVideoUrl(null);
    setSaveStatus("idle");
    setVideoUploadStatus("idle");
    saveWorkoutInFlightRef.current = false;
    lastPersistPayloadRef.current = null;
    savedWorkoutDocIdRef.current = null;
    analysisStartedRef.current = false;
    videoFileRef.current = null;
    setComparisonMode(false);
    setComparisonUserLandmarks(null);
    setComparisonUserDiag(null);
    globalMinKneeRef.current = 400;
    globalDeepestLmRef.current = null;
    globalDeepestDiagRef.current = null;
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
    const c = canvasRef.current;
    if (c) {
      const ctx = c.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, c.width, c.height);
    }
  }, [videoObjectUrl]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setHistory([]);
      resetLocalSession();
      if (u) void fetchHistory();
      setAuthLoading(false);
    });
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchHistory() {
    if (!auth.currentUser) {
      setHistory([]);
      return;
    }
    setLoadingHistory(true);
    try {
      // Newest session first (required for "History" / recent list UX)
      const q = query(
        collection(db, "workouts"),
        where("userId", "==", auth.currentUser.uid),
        orderBy("createdAt", "desc"),
        limit(5)
      );
      const snap = await getDocs(q);
      const rows: WorkoutSession[] = snap.docs.map((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        let summaryTable: SummaryRow[] = [];
        const rawFeedback = d.feedbackTable;
        const rawSummary = d.summaryTable;
        const raw = rawFeedback ?? rawSummary;
        if (typeof raw === "string") {
          try {
            summaryTable = JSON.parse(raw) as SummaryRow[];
          } catch {
            summaryTable = [];
          }
        } else if (Array.isArray(raw)) {
          summaryTable = raw as SummaryRow[];
        }
        let risks: string[] = [];
        if (Array.isArray(d.risks)) risks = d.risks as string[];
        const createdAt =
          d.createdAt && typeof (d.createdAt as { toDate?: () => Date }).toDate === "function"
            ? new Date((d.createdAt as { toDate: () => Date }).toDate()).toLocaleString()
            : "";
        return {
          id: docSnap.id,
          createdAt,
          score: Number(d.score ?? 0),
          repCount: Number(d.repCount ?? 0),
          averageKneeAngle:
            typeof d.averageKneeAngle === "number" && !Number.isNaN(d.averageKneeAngle)
              ? d.averageKneeAngle
              : Number(d.averageKneeAngle) || 0,
          videoUrl: String(d.videoUrl ?? ""),
          summaryTable,
          risks,
          encouragement: (d.encouragement as string) ?? null,
          userDisplayName: String(d.userDisplayName ?? ""),
        };
      });
      setHistory(rows);
    } catch (e) {
      console.error("fetchHistory", e);
      setHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  }

  /** Load / reload MediaPipe after prior instance is closed (avoids leaks between uploads). */
  useEffect(() => {
    let cancelled = false;

    async function mountPose() {
      setLoadingAI(true);
      try {
        const vision = await (
          await import("@mediapipe/tasks-vision")
        ).FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm"
        );
        const { PoseLandmarker } = await import("@mediapipe/tasks-vision");

        const tryCreate = async (delegate: "GPU" | "CPU") =>
          PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath:
                "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task",
              delegate,
            },
            runningMode: "VIDEO",
            minPoseDetectionConfidence: 0.5,
            minPosePresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });

        let lm: import("@mediapipe/tasks-vision").PoseLandmarker | null = null;
        try {
          lm = await tryCreate("GPU");
        } catch {
          lm = await tryCreate("CPU");
        }
        if (cancelled) {
          lm.close();
          return;
        }
        poseLandmarkerRef.current = lm;
        poseConnectionsRef.current = PoseLandmarker.POSE_CONNECTIONS;
        disposeLandmarkerRef.current = () => {
          lm?.close();
        };
        setLoadingAI(false);
      } catch (err) {
        console.error("PoseLandmarker init", err);
        if (!cancelled) setLoadingAI(false);
      }
    }

    void mountPose();

    return () => {
      cancelled = true;
      disposeLandmarkerRef.current?.();
      disposeLandmarkerRef.current = null;
      poseLandmarkerRef.current = null;
      poseConnectionsRef.current = null;
    };
  }, []);

  /** Between uploads: close MediaPipe, then remount fresh instance. */
  const recyclePoseLandmarker = useCallback(async () => {
    disposeLandmarkerRef.current?.();
    disposeLandmarkerRef.current = null;
    poseLandmarkerRef.current = null;
    poseConnectionsRef.current = null;
    try {
      const vision = await (
        await import("@mediapipe/tasks-vision")
      ).FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm"
      );
      const { PoseLandmarker } = await import("@mediapipe/tasks-vision");
      const tryCreate = async (delegate: "GPU" | "CPU") =>
        PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath:
              "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task",
            delegate,
          },
          runningMode: "VIDEO",
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
      let lm: import("@mediapipe/tasks-vision").PoseLandmarker | null = null;
      try {
        lm = await tryCreate("GPU");
      } catch {
        lm = await tryCreate("CPU");
      }
      poseLandmarkerRef.current = lm;
      poseConnectionsRef.current = PoseLandmarker.POSE_CONNECTIONS;
      disposeLandmarkerRef.current = () => {
        lm?.close();
      };
    } catch (e) {
      console.error("recyclePoseLandmarker", e);
    } finally {
      setLoadingAI(false);
    }
  }, []);

  const triggerFilePicker = () => fileInputRef.current?.click();

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !user) return;

    resetLocalSession();
    await recyclePoseLandmarker();

    const url = URL.createObjectURL(file);
    setVideoObjectUrl(url);
    videoFileRef.current = file;
    setAnalyzing(true);
    setIsProcessing(true);
    setIsFinished(false);
    setFeedbackMain("Loading video…");

    requestAnimationFrame(() => {
      if (videoRef.current) {
        videoRef.current.src = url;
        videoRef.current.load();
      }
    });
  }

  const saveWorkout = useCallback(async (file: File | null, reps: RepSample[]) => {
    if (!auth.currentUser) return;
    if (saveWorkoutInFlightRef.current) return;
    saveWorkoutInFlightRef.current = true;
    lastPersistPayloadRef.current = { file, reps };
    setSaveStatus("saving");

    const feedbackTable = buildSummaryRows(reps);
    const score = computeCalibratedScore(reps);
    const averageKneeAngle = reps.length ? reps.reduce((s, r) => s + r.kneeDeg, 0) / reps.length : 0;
    const { risks, encouragement } = buildRisksAndCompliment(reps, feedbackTable, score);

    setDoneScore(score);
    setDoneSummary(feedbackTable);
    setDoneRisks(risks);
    setDoneEncouragement(encouragement);
    setDoneVideoUrl(null);
    setVideoUploadStatus(file ? "uploading" : "idle");

    let workoutDocId: string | null = null;

    try {
      const docRef = await addDoc(collection(db, "workouts"), {
        userId: auth.currentUser.uid,
        userDisplayName: auth.currentUser.displayName || "",
        score,
        repCount: reps.length,
        averageKneeAngle,
        feedbackTable,
        summaryTable: feedbackTable,
        videoUrl: "",
        videoUrlPending: Boolean(file),
        risks,
        encouragement,
        createdAt: serverTimestamp(),
      });
      workoutDocId = docRef.id;
      savedWorkoutDocIdRef.current = docRef.id;
      setSaveStatus("saved");
      await fetchHistory();
    } catch (err) {
      console.error("Firestore save failed", err);
      setSaveStatus("error");
      setVideoUploadStatus("idle");
      return;
    } finally {
      saveWorkoutInFlightRef.current = false;
    }

    if (!file || !workoutDocId) {
      setVideoUploadStatus("done");
      return;
    }

    void (async () => {
      try {
        const safeName = file.name.replace(/[^\w.\-]+/g, "_");
        const path = `users/${auth.currentUser!.uid}/workouts/${Date.now()}_${safeName}`;
        const storageRef = ref(storage, path);
        await uploadBytes(storageRef, file, { contentType: file.type || "video/mp4" });
        const videoUrl = await getDownloadURL(storageRef);
        await updateDoc(doc(db, "workouts", workoutDocId), {
          videoUrl,
          videoUrlPending: false,
        });
        setDoneVideoUrl(videoUrl);
        setVideoUploadStatus("done");
        await fetchHistory();
      } catch (err) {
        console.error("Storage upload / URL update failed", err);
        setVideoUploadStatus("error");
      }
    })();
  }, []);

  const retryVideoUpload = useCallback(async () => {
    const wid = savedWorkoutDocIdRef.current;
    const file = lastPersistPayloadRef.current?.file;
    if (!wid || !file || !auth.currentUser) return;
    setVideoUploadStatus("uploading");
    try {
      const safeName = file.name.replace(/[^\w.\-]+/g, "_");
      const path = `users/${auth.currentUser.uid}/workouts/${Date.now()}_${safeName}`;
      const storageRef = ref(storage, path);
      await uploadBytes(storageRef, file, { contentType: file.type || "video/mp4" });
      const videoUrl = await getDownloadURL(storageRef);
      await updateDoc(doc(db, "workouts", wid), {
        videoUrl,
        videoUrlPending: false,
      });
      setDoneVideoUrl(videoUrl);
      setVideoUploadStatus("done");
      await fetchHistory();
    } catch (err) {
      console.error("retryVideoUpload failed", err);
      setVideoUploadStatus("error");
    }
  }, []);

  function beginPosePipeline() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !poseLandmarkerRef.current) return;
    if (analysisStartedRef.current) return;
    analysisStartedRef.current = true;

    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    setVideoAspect(vw / Math.max(1, vh));

    canvas.width = vw;
    canvas.height = vh;

    completedRepsRef.current = [];
    setRepCount(0);
    repFsmRef.current = { phase: "standing", depthReached: false, bestSample: null };
    setFeedbackMain("Analyzing your form…");
    globalMinKneeRef.current = 400;
    globalDeepestLmRef.current = null;
    globalDeepestDiagRef.current = null;
    setComparisonUserLandmarks(null);
    setComparisonUserDiag(null);
    setComparisonMode(false);

    const connections = poseConnectionsRef.current ?? [];

    let running = true;

    const step = () => {
      if (!running || !videoRef.current || !canvasRef.current || !poseLandmarkerRef.current) return;

      const ctx = canvasRef.current.getContext("2d");
      if (!ctx) {
        rafRef.current = requestAnimationFrame(step);
        return;
      }

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (video.paused || video.ended) {
        running = false;
        const reps = completedRepsRef.current;
        const snapLm = globalDeepestLmRef.current;
        const snapDg = globalDeepestDiagRef.current;
        setComparisonUserLandmarks(snapLm ? snapLm.map((p) => ({ ...p })) : null);
        setComparisonUserDiag(snapDg);
        setIsFinished(true);
        setIsProcessing(false);
        setAnalyzing(false);
        void (async () => {
          setSaveStatus("saving");
          await saveWorkout(videoFileRef.current, reps);
          await recyclePoseLandmarker();
        })();
        return;
      }

      const now = performance.now();

      let result: import("@mediapipe/tasks-vision").PoseLandmarkerResult;
      try {
        result = poseLandmarkerRef.current.detectForVideo(video, now);
      } catch {
        rafRef.current = requestAnimationFrame(step);
        return;
      }

      const landmarks = result.landmarks?.[0];
      if (!landmarks) {
        setFeedbackMain("Body not fully visible — use a side view and stay in frame.");
        setLiveDiag(null);
        rafRef.current = requestAnimationFrame(step);
        return;
      }

      drawSkeleton(ctx, landmarks, canvas.width, canvas.height, connections);

      const diag = analyzeFrame(landmarks, canvas.width, canvas.height);
      if (!diag) {
        rafRef.current = requestAnimationFrame(step);
        return;
      }
      setLiveDiag(diag);

      const knee = diag.kneeDeg;
      if (knee < globalMinKneeRef.current) {
        globalMinKneeRef.current = knee;
        globalDeepestLmRef.current = landmarks.map((l) => ({
          x: l.x,
          y: l.y,
          z: l.z ?? 0,
          visibility: l.visibility ?? 1,
        }));
        globalDeepestDiagRef.current = { ...diag, kneeDeg: knee };
      }

      const fsm = repFsmRef.current;

      if (knee < STANDING_THRESHOLD_DEG && fsm.phase === "standing") {
        fsm.phase = "squatting";
        fsm.depthReached = false;
        fsm.bestSample = { ...diag, kneeDeg: knee };
      }

      if (fsm.phase === "squatting") {
        if (knee < DEPTH_THRESHOLD_DEG) {
          fsm.depthReached = true;
        }
        if (!fsm.bestSample || knee < fsm.bestSample.kneeDeg) {
          fsm.bestSample = {
            kneeDeg: knee,
            torsoDeg: diag.torsoDeg,
            headDeg: diag.headDeg,
            handsDeg: diag.handsDeg,
            heelLift: diag.heelLift,
          };
        }

        if (!fsm.depthReached && knee > STANDING_THRESHOLD_DEG) {
          fsm.phase = "standing";
          fsm.bestSample = null;
        } else if (fsm.depthReached && knee > STANDING_THRESHOLD_DEG) {
          const sample = fsm.bestSample;
          if (sample) {
            completedRepsRef.current.push(sample);
            setRepCount(completedRepsRef.current.length);
          }
          fsm.phase = "standing";
          fsm.depthReached = false;
          fsm.bestSample = null;
        }
      }

      setFeedbackMain(
        fsm.phase === "squatting" && !fsm.depthReached
          ? "Seeking depth — break parallel."
          : fsm.depthReached && fsm.phase === "squatting"
            ? "Drive up — finish tall."
            : "Standing segment — ready for next rep."
      );

      rafRef.current = requestAnimationFrame(step);
    };

    void video.play().catch(() => {
      setFeedbackMain("Could not autoplay — tap the video once, then try again.");
    });
    rafRef.current = requestAnimationFrame(step);
  }

  const handleSignOut = () => {
    void signOut(auth);
    setUser(null);
    setHistory([]);
    resetLocalSession();
  };

  const GLASS_BG = "bg-[rgba(10,22,20,0.69)] backdrop-blur-[6px]";
  const NEON = "shadow-[0_0_10px_3px_#00FF8855] border-[1.5px] border-[#00FF88]/80";
  const BTN = "transition-all font-bold px-6 py-2.5 rounded-full text-sm md:text-base";
  const BTN_NEON = `${BTN} ${GLASS_BG} border border-[#00FF88]/80 text-[#00FF88] shadow-[0_1px_20px_#00FF8855] hover:bg-[#00FF8822] hover:scale-[1.02]`;
  const BTN_ALERT = `${BTN} ${GLASS_BG} border border-[#FF3E3E]/60 text-[#FF3E3E] shadow-[0_1px_20px_#FF3E3E33] hover:bg-[#FF3E3E22]`;
  const BTN_SEC = `${BTN} ${GLASS_BG} border border-[#00A3FF]/80 text-[#00A3FF] shadow-[0_1px_15px_#00A3FF22] hover:bg-[#00A3FF22] hover:scale-[1.02]`;

  const bestSession =
    history.length > 0 ? history.reduce((a, b) => (a.score >= b.score ? a : b), history[0]) : null;

  if (authLoading) {
    return (
      <div className="min-h-[40vh] flex items-center justify-center text-[#00FF88]">
        <Loader className="w-6 h-6 animate-spin mr-3" /> Preparing coach…
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-[50vh] flex flex-col items-center justify-center px-4">
        <Trophy className="w-16 h-16 text-[#00FF88] mb-5 drop-shadow-[0_0_60px_#00FF8850]" />
        <h2 className="text-2xl md:text-3xl font-extrabold text-white mb-2 text-center">AI Biomechanics Coach</h2>
        <p className="text-slate-400 mb-8 text-center max-w-md">
          Sign in with Google to analyze squats, save sessions to the cloud, and review your last five workouts.
        </p>
        <button
          type="button"
          className={BTN_NEON}
          onClick={async () => {
            try {
              await signInWithPopup(auth, googleProvider);
            } catch {
              window.alert("Sign in failed. Please try again.");
            }
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="https://www.svgrepo.com/show/475656/google-color.svg"
            className="w-6 h-6 inline-block mr-2 align-middle"
            alt=""
          />
          Sign in with Google
        </button>
      </div>
    );
  }

  if (loadingAI) {
    return (
      <div className="min-h-[40vh] flex items-center justify-center text-[#00FF88]">
        <Loader className="w-6 h-6 animate-spin mr-3" /> Loading pose engine…
      </div>
    );
  }

  return (
    <div className="relative w-full max-w-5xl mx-auto text-white px-1 md:px-2 py-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={handleFileSelected}
      />

      {/* Top bar */}
      <header className="flex items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-2 min-w-0">
          <Trophy className="w-8 h-8 text-[#00FF88] shrink-0" />
          <div className="min-w-0">
            <div className="font-black text-[#00FF88] tracking-widest text-xs md:text-sm truncate">BIOMECHANICS COACH</div>
            <div className="text-[11px] text-slate-500 truncate">{user.displayName || user.email}</div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            title="Upload workout video"
            className={`p-2.5 rounded-full ${GLASS_BG} border border-[#00FF88]/70 text-[#00FF88] hover:bg-[#00FF8822]`}
            onClick={triggerFilePicker}
          >
            <Plus className="w-5 h-5" />
          </button>
          <button
            type="button"
            title="Upload workout video"
            className={`hidden sm:inline-flex items-center gap-2 px-4 py-2 rounded-full ${GLASS_BG} border border-[#00A3FF]/70 text-[#00A3FF] text-sm font-bold hover:bg-[#00A3FF22]`}
            onClick={triggerFilePicker}
          >
            <Upload className="w-4 h-4" />
            Upload
          </button>
          <button type="button" className={BTN_ALERT + " !px-3 !py-2"} onClick={handleSignOut} title="Sign out">
            <LogOut className="w-5 h-5" />
          </button>
        </div>
      </header>

      <nav
        className={`flex gap-1 sm:gap-2 mb-6 p-1 rounded-2xl ${GLASS_BG} border border-slate-700/80`}
        aria-label="Main sections"
      >
        {(
          [
            { id: "analyze" as const, label: "Analyze", Icon: Activity },
            { id: "history" as const, label: "History", Icon: History },
            { id: "guide" as const, label: "Guide", Icon: BookOpen },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setMainTab(id)}
            className={`flex-1 flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs sm:text-sm font-bold transition-colors ${
              mainTab === id
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/50 shadow-[0_0_12px_rgba(16,185,129,0.25)]"
                : "text-slate-400 hover:text-white hover:bg-white/5 border border-transparent"
            }`}
          >
            <Icon className="w-4 h-4 shrink-0" />
            {label}
          </button>
        ))}
      </nav>

      {mainTab === "analyze" && (
        <>
      {/* Video stage: aspect follows media; contain = no crop/stretch */}
      <div
        className={`relative w-full overflow-hidden rounded-3xl border-2 border-[#172820] ${GLASS_BG} ${NEON}`}
        style={{ aspectRatio: `${Number(videoAspect.toFixed(4))}` }}
      >
        <video
          ref={videoRef}
          className="absolute inset-0 w-full h-full object-contain z-0 bg-black"
          muted
          playsInline
          preload="auto"
          onLoadedData={() => {
            if (!videoFileRef.current) return;
            beginPosePipeline();
          }}
        />
        <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-contain z-10 pointer-events-none" />

        {!analyzing && !isFinished && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-6 bg-black/35">
            <button type="button" className={BTN_NEON + " flex flex-col items-center gap-2 text-lg px-10 py-8"} onClick={triggerFilePicker}>
              <Upload className="w-8 h-8" />
              Upload Workout Video
            </button>
          </div>
        )}

        {analyzing && isProcessing && (
          <div className="absolute top-3 left-3 z-30 flex flex-col gap-2">
            <div className="px-3 py-2 rounded-xl border border-[#00FF88]/60 bg-black/55 text-[#00FF88] font-black text-sm">
              Reps <span className="text-white text-xl ml-2">{repCount}</span>
            </div>
            <div className="text-[11px] text-slate-300 max-w-[200px] leading-snug bg-black/45 rounded-lg px-2 py-1 border border-white/10">
              Rep rules: knee &lt;{DEPTH_THRESHOLD_DEG}° depth, return &gt;{STANDING_THRESHOLD_DEG}° (hip 24–knee 26–ankle 28).
            </div>
          </div>
        )}

        {analyzing && liveDiag && (
          <div className="absolute top-3 right-3 z-30 grid gap-1.5 max-w-[46%]">
            <MetricPill label="Knee (R)" value={`${liveDiag.kneeDeg.toFixed(0)}°`} ok={liveDiag.kneeDeg <= 100} />
            <MetricPill label="Torso" value={`${liveDiag.torsoDeg.toFixed(0)}°`} ok={liveDiag.torsoDeg <= 22} />
            <MetricPill label="Head" value={`${liveDiag.headDeg.toFixed(0)}°`} ok={liveDiag.headDeg <= 22} />
            <MetricPill
              label="Hands"
              value={`${liveDiag.handsDeg.toFixed(0)}°`}
              ok={liveDiag.handsDeg >= 5 && liveDiag.handsDeg <= 45}
            />
          </div>
        )}

        {analyzing && (
          <div className="absolute bottom-3 inset-x-3 z-30 flex justify-center">
            <div className="rounded-2xl bg-black/55 px-4 py-2 border border-[#00A3FF]/50 text-sm font-semibold text-center">
              {feedbackMain}
            </div>
          </div>
        )}
      </div>

      {/* Done screen */}
      {isFinished && (
        <section className={`mt-6 rounded-3xl p-5 md:p-7 border ${GLASS_BG} ${NEON}`}>
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4 mb-4">
            <div>
              <h2 className="text-2xl font-black text-white tracking-tight">Session complete</h2>
              <p className="text-slate-400 text-sm mt-1">
                Scoring starts from 100 with calibrated deductions for depth and lean; consistent sets of four or more reps earn a bonus.
              </p>
            </div>
            <div className="text-center md:text-right">
              <div className="text-xs uppercase tracking-widest text-slate-500">Overall score</div>
              <div className="text-5xl font-black text-[#00FF88]">{doneScore}</div>
              <div className="text-xs text-slate-500">out of 100</div>
            </div>
          </div>

          <SummaryTable rows={doneSummary} />

          <div className="mt-4 flex flex-col sm:flex-row sm:items-center gap-3 rounded-2xl border border-slate-700/80 bg-black/30 px-4 py-3">
            <button
              type="button"
              disabled={saveStatus === "saving" || saveStatus === "saved"}
              className={`inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold border shrink-0 ${
                saveStatus === "error"
                  ? "border-amber-500/80 text-amber-200 hover:bg-amber-500/10 disabled:opacity-50"
                  : saveStatus === "saved"
                    ? "border-emerald-600/60 text-emerald-300/90 cursor-not-allowed opacity-80"
                    : "border-[#00FF88]/70 text-[#00FF88] hover:bg-[#00FF8818] disabled:opacity-60 disabled:cursor-not-allowed"
              }`}
              onClick={
                saveStatus === "error"
                  ? () => {
                      const p = lastPersistPayloadRef.current;
                      if (p) void saveWorkout(p.file, p.reps);
                    }
                  : undefined
              }
            >
              {saveStatus === "saving" && <Loader className="w-4 h-4 animate-spin" />}
              {saveStatus === "saving" && "Saving workout…"}
              {saveStatus === "saved" && "Saved to history"}
              {saveStatus === "error" && "Retry save"}
            </button>
            <div className="text-xs text-slate-400 leading-relaxed">
              {saveStatus === "saving" && "Writing score, averages, and coaching table to Firestore…"}
              {saveStatus === "saved" && videoUploadStatus === "uploading" && "Video is uploading; the history link updates when the URL is ready."}
              {saveStatus === "saved" && videoUploadStatus === "done" && "Video link saved to this session."}
              {saveStatus === "saved" && videoUploadStatus === "idle" && "Session stored (no video file for this run)."}
              {saveStatus === "saved" && videoUploadStatus === "error" && (
                <span className="flex flex-wrap items-center gap-2">
                  Video URL could not be stored yet.
                  <button type="button" className="text-[#00A3FF] underline font-semibold" onClick={() => void retryVideoUpload()}>
                    Retry video upload
                  </button>
                </span>
              )}
              {saveStatus === "error" && "Firestore write failed. Your report is still on screen — retry to persist."}
            </div>
          </div>

          {doneEncouragement && (
            <div className="mt-4 flex gap-2 items-start rounded-2xl border border-[#00FF88]/40 bg-[#00FF8811] px-3 py-2 text-sm text-emerald-100">
              <Sparkles className="w-5 h-5 shrink-0 text-[#00FF88]" />
              <span>{doneEncouragement}</span>
            </div>
          )}

          {doneRisks.length > 0 && (
            <div className="mt-4 rounded-2xl border border-[#f97316]/40 bg-[#f9731614] px-3 py-3">
              <div className="flex items-center gap-2 text-orange-200 font-bold text-sm mb-2">
                <AlertTriangle className="w-4 h-4" />
                Injury-risk context
              </div>
              <ul className="list-disc pl-5 space-y-1 text-sm text-orange-50/95">
                {doneRisks.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          )}

          {doneVideoUrl && (
            <a
              href={doneVideoUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-4 inline-flex items-center gap-2 text-sm text-[#00A3FF] hover:underline"
            >
              <ExternalLink className="w-4 h-4" />
              Open uploaded video (Firebase Storage)
            </a>
          )}

          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <button type="button" className={BTN_NEON + " w-full justify-center"} onClick={resetLocalSession}>
              <Upload className="w-4 h-4 inline mr-2" />
              Upload Another Video
            </button>
            <button
              type="button"
              className={BTN_SEC + " w-full justify-center"}
              onClick={() => {
                setMainTab("history");
                requestAnimationFrame(() =>
                  document.getElementById("recent-workouts")?.scrollIntoView({ behavior: "smooth", block: "start" })
                );
              }}
            >
              <History className="w-4 h-4 inline mr-2" />
              View History
            </button>
            <button
              type="button"
              disabled={!comparisonUserLandmarks}
              title={!comparisonUserLandmarks ? "No pose captured at your deepest point" : "Compare to ideal bottom position"}
              className={
                BTN_SEC +
                " w-full justify-center !border-violet-500/60 !text-violet-200 disabled:opacity-40 disabled:cursor-not-allowed"
              }
              onClick={() => setComparisonMode(true)}
            >
              Compare Form
            </button>
          </div>
        </section>
      )}

      {comparisonMode && mainTab === "analyze" && (
        <div className="mt-6">
          <div className="flex justify-end mb-2">
            <button type="button" className="text-sm text-slate-400 hover:text-white underline" onClick={() => setComparisonMode(false)}>
              Close comparison
            </button>
          </div>
          <FormComparisonPanels
            userLandmarks={comparisonUserLandmarks}
            userKneeDeg={comparisonUserDiag?.kneeDeg ?? 0}
            userTorsoDeg={comparisonUserDiag?.torsoDeg ?? 0}
            scaledUserLandmarks={scaledComparisonUser}
          />
        </div>
      )}
        </>
      )}

      {mainTab === "history" && (
        <section id="recent-workouts" className="mt-2 scroll-mt-24">
        <div className="flex items-center justify-between mb-3">
          <h3 className="flex items-center gap-2 font-black text-[#00A3FF] tracking-wide text-lg">
            <History className="w-5 h-5" />
            Recent Workouts
          </h3>
          <button type="button" className="text-xs text-slate-400 hover:text-white underline" onClick={() => void fetchHistory()}>
            Refresh
          </button>
        </div>

        {loadingHistory ? (
          <div className="text-[#00FF88] text-sm py-2">Loading…</div>
        ) : history.length === 0 ? (
          <p className="text-slate-500 text-sm">No saved sessions yet. Finish an analysis to build history.</p>
        ) : (
          <div className="space-y-4">
            {bestSession && (
              <button
                type="button"
                onClick={() => setHistoryDetail(bestSession)}
                className={`w-full text-left rounded-2xl p-4 border-2 border-[#fbbf24]/60 bg-gradient-to-r from-[#422006]/80 to-[#0f172a]/80`}
              >
                <div className="text-xs font-black uppercase tracking-widest text-amber-200 mb-1">Personal best</div>
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <div className="text-3xl font-black text-amber-300">{bestSession.score}</div>
                    <div className="text-xs text-amber-100/80">
                      {bestSession.createdAt} · {bestSession.repCount} reps
                    </div>
                  </div>
                  <span className="text-xs text-amber-200 underline">View full report</span>
                </div>
              </button>
            )}

            {history
              .filter((s) => !bestSession || s.id !== bestSession.id)
              .map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setHistoryDetail(s)}
                className={`w-full text-left rounded-2xl p-4 border border-slate-700 ${GLASS_BG} hover:border-[#00A3FF]/60 transition-colors`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs text-slate-500 font-mono">{s.createdAt}</div>
                    <div className="text-lg font-black text-white">
                      Score <span className="text-[#00FF88]">{s.score}</span>
                      <span className="text-slate-500 text-sm font-normal"> / 100</span>
                    </div>
                    <div className="text-xs text-slate-400">{s.repCount} reps</div>
                  </div>
                  {s.videoUrl ? (
                    <span className="text-xs text-[#00A3FF] flex items-center gap-1">
                      <ExternalLink className="w-3.5 h-3.5" />
                      Video on file
                    </span>
                  ) : (
                    <span className="text-xs text-slate-600">No video link</span>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
        </section>
      )}

      {mainTab === "guide" && (
        <div className={`mt-2 rounded-3xl p-5 md:p-8 border border-slate-800 ${GLASS_BG}`}>
          <SquatGuideSection />
        </div>
      )}

      {historyDetail && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-lg p-3">
          <div className={`w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-3xl border border-[#00FF88]/40 ${GLASS_BG} p-6 shadow-2xl`}>
            <div className="flex items-start justify-between gap-3 mb-2">
              <div>
                <h4 className="text-xl font-black text-white">Session report</h4>
                <p className="text-xs text-slate-500 font-mono mt-1">{historyDetail.createdAt}</p>
              </div>
              <button type="button" className="text-slate-400 hover:text-white text-sm shrink-0" onClick={() => setHistoryDetail(null)}>
                Close
              </button>
            </div>
            <div className="text-4xl font-black text-[#00FF88] mb-1">
              {historyDetail.score}
              <span className="text-lg text-slate-500 font-normal"> / 100</span>
            </div>
            <p className="text-sm text-slate-400 mb-4">{historyDetail.repCount} reps recorded</p>

            <SummaryTable rows={historyDetail.summaryTable} />

            {historyDetail.encouragement && (
              <div className="mt-4 text-sm text-emerald-100 border border-emerald-500/30 rounded-xl px-3 py-2 bg-emerald-500/10">
                {historyDetail.encouragement}
              </div>
            )}
            {historyDetail.risks?.length > 0 && (
              <ul className="mt-3 list-disc pl-5 text-sm text-orange-100/90 space-y-1">
                {historyDetail.risks.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}

            {historyDetail.videoUrl ? (
              <a
                href={historyDetail.videoUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-5 inline-flex items-center gap-2 text-[#00A3FF] text-sm font-semibold hover:underline"
              >
                <ExternalLink className="w-4 h-4" />
                Open session video
              </a>
            ) : (
              <p className="mt-4 text-xs text-slate-600">No video URL stored for this session.</p>
            )}

            <button type="button" className={BTN_NEON + " w-full mt-6"} onClick={() => setHistoryDetail(null)}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SummaryTable({ rows }: { rows: SummaryRow[] }) {
  if (!rows.length) {
    return <p className="text-sm text-slate-500">No completed reps met the depth rule — try a clearer side view.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-700">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="bg-slate-900/80 text-slate-300 text-xs uppercase tracking-wider">
            <th className="px-3 py-2 border-b border-slate-700">Metric</th>
            <th className="px-3 py-2 border-b border-slate-700">Your avg</th>
            <th className="px-3 py-2 border-b border-slate-700">Ideal range</th>
            <th className="px-3 py-2 border-b border-slate-700">Professional suggestion</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.metric} className="border-b border-slate-800/80 last:border-0">
              <td className="px-3 py-2 font-semibold text-white whitespace-nowrap">{row.metric}</td>
              <td className="px-3 py-2 text-[#00A3FF] font-mono">{row.yourAvg}</td>
              <td className="px-3 py-2 text-slate-300">{row.idealRange}</td>
              <td className="px-3 py-2 text-slate-200">{row.suggestion}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MetricPill({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  const status = ok ? "EXCELLENT" : "CORRECTION REQUIRED";
  const color = ok ? COLOR_BY_LEVEL.EXCELLENT : COLOR_BY_LEVEL["CORRECTION REQUIRED"];
  return (
    <div className="rounded-xl px-2 py-1.5 text-[11px] font-bold border bg-black/55" style={{ borderColor: color, color }}>
      <div className="opacity-80">{label}</div>
      <div className="text-sm">{value}</div>
      <div className="text-[9px] font-semibold opacity-90">{status}</div>
    </div>
  );
}


