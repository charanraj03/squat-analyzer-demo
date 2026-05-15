"use client";

import React from 'react';
import dynamic from 'next/dynamic';
import { Target, Zap, TrendingUp } from 'lucide-react';

/**
 * THE CLEANEST IMPORT
 * 1. Step out of 'app/' using '../'
 * 2. Step into 'components/'
 * 3. Reference 'SquatAnalyzer' (ensure filename is exactly this)
 */
const SquatAnalyzer = dynamic(
  () => import('../components/SquatAnalyzer'), 
  { 
    ssr: false,
    loading: () => (
      <div className="flex flex-col items-center justify-center min-h-[450px] py-16 bg-slate-900/20 rounded-3xl border border-slate-800/50">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-cyan-500 mb-4"></div>
        <div className="text-cyan-200 font-medium tracking-widest animate-pulse uppercase text-sm">
          Initializing AI Coach...
        </div>
      </div>
    )
  }
);

export default function Home() {
  return (
    <main className="min-h-screen bg-[#020617] text-white flex flex-col items-center p-6 md:p-12 relative overflow-hidden">
      
      {/* Decorative Glows */}
      <div className="absolute top-0 left-1/4 w-96 h-96 bg-[#22d3ee] rounded-full blur-[160px] opacity-20 pointer-events-none"></div>
      <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-[#10b981] rounded-full blur-[160px] opacity-10 pointer-events-none"></div>

      {/* Hero Header */}
      <div className="text-center mt-16 mb-20 z-10 relative">
        <span className="inline-block px-4 py-1 mb-3 rounded-full bg-slate-800/60 border border-slate-700 text-xs text-slate-300 tracking-wider uppercase font-medium">
          Vision-Based Performance Tracking
        </span>
        
        <h1 className="text-6xl md:text-7xl font-extrabold mb-6 tracking-tighter bg-gradient-to-r from-cyan-400 via-teal-300 to-emerald-400 bg-clip-text text-transparent leading-tight">
          Master Your Form
        </h1>
        <p className="text-slate-400 text-xl md:text-2xl max-w-3xl mx-auto font-light leading-relaxed">
          Upload your squat video for <strong className="text-white font-semibold">real-time biomechanical analysis</strong>.
        </p>
      </div>

      {/* Main Analyzer Container */}
      <div className="w-full max-w-5xl z-10 relative group">
        <div className="absolute -inset-1 rounded-[32px] bg-gradient-to-r from-cyan-600 to-emerald-600 opacity-20 group-hover:opacity-30 blur transition duration-500"></div>
        <div className="relative bg-slate-950/80 backdrop-blur-sm border border-slate-800 rounded-3xl p-4 md:p-10 shadow-2xl overflow-hidden min-h-[400px]">
          <SquatAnalyzer />
        </div>
      </div>

      {/* Feature Steps */}
      <div className="mt-24 mb-12 grid grid-cols-1 md:grid-cols-3 gap-8 z-10 relative w-full max-w-6xl">
        {[
          { icon: Target, step: "1. Upload", text: "Submit a clear side-view video." },
          { icon: Zap, step: "2. Analyze", text: "AI maps 33 key skeleton landmarks." },
          { icon: TrendingUp, step: "3. Results", text: "Get scoring based on vertical back alignment." },
        ].map((item, i) => (
          <div key={i} className="bg-slate-900/50 border border-slate-800/60 rounded-2xl p-6 flex flex-col items-center text-center group hover:border-cyan-800/80 transition-all duration-300">
            <div className="w-14 h-14 rounded-full bg-slate-800/50 flex items-center justify-center mb-5 border border-slate-700 group-hover:bg-cyan-950 transition-colors">
              <item.icon className="w-7 h-7 text-cyan-400 group-hover:scale-110 transition-transform" />
            </div>
            <p className="font-bold text-lg text-slate-100 tracking-tight mb-1">{item.step}</p>
            <p className="text-slate-400 font-light leading-relaxed">{item.text}</p>
          </div>
        ))}
      </div>
    </main>
  );
}