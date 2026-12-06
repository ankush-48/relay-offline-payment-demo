"use client";

import { useEffect, useState } from "react";

const scenes = [
  { label: "Offline", icon: "◷", title: "Payment saved", copy: "The request is waiting on your device.", color: "amber" },
  { label: "Reconnecting", icon: "↗", title: "Sending your request", copy: "The connection is back. Relay hands the packet to a virtual bridge.", color: "violet" },
  { label: "Confirmed", icon: "✓", title: "Practice payment confirmed", copy: "The demo server updated both balances.", color: "green" }
];

export default function Preview() {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setPlaying(!query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") setIndex((current) => (current + 1) % scenes.length);
    }, 3200);
    return () => clearInterval(timer);
  }, [playing]);
  const scene = scenes[index];
  return <div className="preview" data-paused={!playing}>
    <div className="preview-glow" aria-hidden="true" />
    <div className="flex items-center justify-between gap-2">
      <span className="preview-label"><i /> PAYMENT PREVIEW</span>
      <button type="button" className="preview-control" onClick={() => setPlaying(!playing)}>{playing ? "Pause motion" : "Play motion"}</button>
    </div>
    <div className="preview-body" key={index}>
      <div className={`scene-icon ${scene.color}`} aria-hidden="true">{scene.icon}</div>
      <p className="scene-amount">₹50.00</p><h2>{scene.title}</h2><p>{scene.copy}</p>
    </div>
    <div className="scene-track grid grid-cols-3 gap-2">
      {scenes.map((item, i) => <button type="button" aria-pressed={i === index} key={item.label}
        onClick={() => { setIndex(i); setPlaying(false); }}>{item.label}</button>)}
    </div>
    <p className="preview-note">Illustrated example · Try your own below</p>
  </div>;
}
