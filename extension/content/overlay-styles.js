(function (root) {
  'use strict';

  root.AeroOverlayCssText = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
}

.ac-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483640;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
}

.ac-stage {
  position: fixed;
  pointer-events: none;
  overflow: visible;
}

.ac-svg {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}

.ac-arrow-anim {
  animation: acFadeIn 130ms ease-out;
}

.ac-class-badge {
  animation: acPopIn 170ms cubic-bezier(0.22, 1.35, 0.36, 1);
  transform-box: fill-box;
  transform-origin: center;
}

@keyframes acFadeIn {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: scale(1); }
}

@keyframes acPopIn {
  from { opacity: 0; transform: scale(0.45); }
  to { opacity: 1; transform: scale(1); }
}

.ac-eval-bar {
  position: fixed;
  border-radius: 5px;
  overflow: hidden;
  background: #111214;
  border: 1px solid #2a2d36;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  pointer-events: none;
}

.ac-eval-track {
  position: relative;
  flex: 1;
  width: 100%;
  background: #181a1f;
  overflow: hidden;
}

.ac-eval-white {
  position: absolute;
  left: 0;
  right: 0;
  background: #eceae4;
  transition: height 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ac-eval-label {
  position: absolute;
  left: 0;
  right: 0;
  text-align: center;
  font-size: 9px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.2px;
  line-height: 1;
  padding: 4px 1px;
  user-select: none;
}

.ac-eval-label.top {
  top: 2px;
  color: #eceae4;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
}

.ac-eval-label.bottom {
  bottom: 2px;
  color: #111214;
}

.ac-wdl-strip {
  height: 12px;
  width: 100%;
  display: flex;
  flex-direction: row;
  border-top: 1px solid #2a2d36;
}

.ac-wdl-w { background: #eceae4; transition: width 200ms ease; }
.ac-wdl-d { background: #5a606e; transition: width 200ms ease; }
.ac-wdl-l { background: #111214; transition: width 200ms ease; }

.ac-alert-banner {
  position: fixed;
  transform: translateX(-50%);
  padding: 6px 14px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 700;
  color: #eceae4;
  background: #991b1b;
  border: 1px solid rgba(239, 68, 68, 0.65);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
  pointer-events: none;
  white-space: nowrap;
}

.ac-alert-banner.mate {
  background: #14532d;
  border-color: rgba(34, 197, 94, 0.65);
  color: #ecfdf5;
}

.ac-hud {
  position: fixed;
  width: 308px;
  pointer-events: auto;
  background: rgba(17, 18, 20, 0.94);
  border: 1px solid #2a2d36;
  border-radius: 10px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.62);
  backdrop-filter: blur(10px);
  color: #eceae4;
  font-size: 12px;
  overflow: hidden;
  user-select: none;
}

.ac-hud.compact { width: 244px; }

.ac-hud.tiktok-mode {
  width: 282px;
  border-color: #d9a441;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(217, 164, 65, 0.25);
}

.ac-hud-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  background: #181a1f;
  border-bottom: 1px solid #2a2d36;
  cursor: grab;
}

.ac-hud-header:active { cursor: grabbing; }

.ac-hud-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.2px;
  color: #eceae4;
}

.ac-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #5a606e;
}

.ac-status-dot.ready {
  background: #22c55e;
  box-shadow: 0 0 6px rgba(34, 197, 94, 0.7);
}

.ac-status-dot.searching {
  background: #d9a441;
  box-shadow: 0 0 8px rgba(217, 164, 65, 0.8);
  animation: acPulse 850ms infinite ease-in-out;
}

.ac-status-dot.error { background: #ef4444; }

@keyframes acPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

.ac-header-badges {
  display: flex;
  align-items: center;
  gap: 5px;
}

.ac-badge-src {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  background: #1e2027;
  color: #8e939e;
  border: 1px solid #2a2d36;
  font-variant-numeric: tabular-nums;
}

.ac-badge-tier {
  font-size: 9.5px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 4px;
  background: #1e2027;
  color: #8e939e;
  border: 1px solid #2a2d36;
}

.ac-badge-tier.pro {
  background: rgba(217, 164, 65, 0.16);
  color: #d9a441;
  border-color: rgba(217, 164, 65, 0.42);
}

.ac-hud-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 10px 2px;
  font-size: 11px;
  color: #8e939e;
  font-variant-numeric: tabular-nums;
}

.ac-autoplay-pill {
  margin: 5px 8px 0;
  padding: 4px 8px;
  border-radius: 5px;
  background: rgba(217, 164, 65, 0.14);
  border: 1px solid rgba(217, 164, 65, 0.45);
  color: #f3c874;
  font-size: 10.5px;
  font-weight: 700;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.ac-hud-opening {
  margin: 5px 8px 0;
  padding: 4px 8px;
  border-radius: 5px;
  background: #181a1f;
  border: 1px solid #2a2d36;
  color: #d9a441;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ac-hud-coach {
  margin: 4px 8px 0;
  padding: 5px 8px;
  border-radius: 5px;
  background: #181a1f;
  border-left: 2px solid #22c55e;
  color: #cbd5e1;
  font-size: 11px;
  line-height: 1.32;
}

.ac-hud-acc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 10px 2px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.ac-acc-pill {
  padding: 2px 7px;
  border-radius: 4px;
  font-weight: 700;
  background: #181a1f;
  border: 1px solid #2a2d36;
}

.ac-acc-pill.white { color: #eceae4; }
.ac-acc-pill.black { color: #8e939e; }

.ac-sparkline-wrap { padding: 4px 10px 4px; }

.ac-sparkline {
  width: 100%;
  height: 28px;
  display: block;
  background: #181a1f;
  border-radius: 4px;
  border: 1px solid #2a2d36;
}

.ac-hud-lines {
  padding: 5px 8px 7px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ac-hud-line {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 7px;
  border-radius: 5px;
  background: #181a1f;
  border: 1px solid #242730;
}

.ac-hud-line.primary {
  background: rgba(34, 197, 94, 0.08);
  border-color: rgba(34, 197, 94, 0.32);
}

.ac-hud-rank { font-size: 10px; font-weight: 700; color: #8e939e; width: 16px; }

.ac-hud-eval {
  font-weight: 800;
  font-size: 11px;
  min-width: 40px;
  color: #22c55e;
  font-variant-numeric: tabular-nums;
}

.ac-hud-pv {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: #eceae4;
}

.ac-hud-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 7px 8px 8px;
  background: #14161a;
  border-top: 1px solid #2a2d36;
}

.ac-hud-btn {
  flex: 1 1 auto;
  min-width: 38px;
  padding: 4px 6px;
  border-radius: 5px;
  border: 1px solid #2a2d36;
  background: #1e2027;
  color: #c9ccd4;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background 110ms ease, border-color 110ms ease, color 110ms ease;
}

.ac-hud-btn:hover { background: #272a33; color: #eceae4; }

.ac-hud-btn.active {
  background: rgba(34, 197, 94, 0.16);
  border-color: rgba(34, 197, 94, 0.55);
  color: #4ade80;
}

.ac-hud-btn.amber.active {
  background: rgba(217, 164, 65, 0.18);
  border-color: rgba(217, 164, 65, 0.65);
  color: #f3c874;
}

.ac-review-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(8, 9, 11, 0.8);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  z-index: 2147483645;
}

.ac-review-modal {
  width: min(700px, 94vw);
  max-height: 86vh;
  background: #111214;
  border: 1px solid #2a2d36;
  border-radius: 10px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.78);
  color: #eceae4;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ac-review-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  background: #181a1f;
  border-bottom: 1px solid #2a2d36;
}

.ac-review-title { font-size: 13.5px; font-weight: 800; letter-spacing: 0.2px; }

.ac-review-body {
  padding: 14px 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ac-review-summary {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.ac-review-card {
  background: #181a1f;
  border: 1px solid #2a2d36;
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ac-review-acc-num {
  font-size: 20px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: #22c55e;
}

.ac-review-progress {
  height: 6px;
  background: #1e2027;
  border-radius: 999px;
  overflow: hidden;
}

.ac-review-progress-fill {
  height: 100%;
  width: 0%;
  background: #d9a441;
  transition: width 150ms ease;
}

.ac-review-chart {
  width: 100%;
  height: 88px;
  background: #181a1f;
  border: 1px solid #2a2d36;
  border-radius: 6px;
}

.ac-review-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.ac-review-table th,
.ac-review-table td {
  padding: 6px 8px;
  border-bottom: 1px solid #22252e;
  text-align: left;
}

.ac-review-table th {
  color: #8e939e;
  font-size: 10.5px;
  text-transform: uppercase;
}

.ac-review-pill {
  display: inline-block;
  padding: 2px 6px;
  border-radius: 4px;
  font-weight: 800;
  font-size: 11px;
  color: #ffffff;
}

.ac-review-note {
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(217, 164, 65, 0.12);
  border: 1px solid rgba(217, 164, 65, 0.35);
  color: #f3c874;
  font-size: 11.5px;
}

.ac-review-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  background: #181a1f;
  border-top: 1px solid #2a2d36;
}
`;
})(typeof globalThis !== 'undefined' ? globalThis : this);
