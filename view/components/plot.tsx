"use client";

import { useEffect, useRef, useState } from "react";

export type PlotPoint = {
  x: number;
  label: string;
  primary: number;
  secondary?: number;
  low?: number;
  high?: number;
  flagged?: boolean;
};

type PlotProps = {
  points: PlotPoint[];
  primaryLabel: string;
  secondaryLabel?: string;
  axisFormat: "units" | "money";
  ariaLabel: string;
  highlight?: number;
  showPoints?: boolean;
  annotation?: { index: number; label: string };
  markers?: { x: number; value: number; label: string; series: "primary" | "secondary" }[];
};

const axes = { left: 44, top: 21, right: 12, bottom: 29 };
const teal = "#087d78";
const navy = "#244c62";

export function Plot({ points, primaryLabel, secondaryLabel, axisFormat, ariaLabel, highlight, showPoints, annotation, markers }: PlotProps) {
  const frame = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [active, setActive] = useState<number>();
  const selected = active ?? highlight;
  const selectedPoint = selected === undefined ? undefined : points[selected];
  const start = points[0].x;
  const end = points[points.length - 1].x;
  const plotWidth = Math.max(1, size.width - axes.left - axes.right);
  const getX = (point: PlotPoint) => axes.left + plotWidth * (point.x - start) / (end - start || 1);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const { width, height } = size;
    const canvas = surface.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.floor(width * ratio);
    canvas.height = Math.floor(height * ratio);
    ctx.scale(ratio, ratio);

    const values = points.flatMap((point) => [point.primary, point.secondary, point.low, point.high])
      .filter((value): value is number => value !== undefined);
    for (const marker of markers ?? []) values.push(marker.value);
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values);
    const estimate = (max - min) / 4 || 1;
    const increment = 10 ** Math.floor(Math.log10(estimate));
    const step = Math.ceil(estimate / increment) * increment;
    const yMin = Math.floor(min / step) * step;
    const yMax = Math.max(step, Math.ceil(max / step) * step);
    const chartBottom = height - axes.bottom;
    const x = (point: { x: number }) => axes.left + plotWidth * (point.x - start) / (end - start || 1);
    const y = (value: number) => chartBottom - (chartBottom - axes.top) * (value - yMin) / (yMax - yMin);

    ctx.font = '11px system-ui, "Noto Sans CJK SC", sans-serif';
    ctx.textBaseline = "middle";
    for (let tick = yMin; tick <= yMax; tick += step) {
      ctx.beginPath();
      ctx.moveTo(axes.left, y(tick));
      ctx.lineTo(width - axes.right, y(tick));
      ctx.strokeStyle = tick === 0 ? "#cbd8df" : "#e8eef1";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.textAlign = "right";
      ctx.fillStyle = "#627987";
      const value = axisFormat === "money" ? tick / 10000 : tick / 1000;
      ctx.fillText(axisFormat === "money" ? String(Number(value.toFixed(1))) : value ? `${value}k` : "0", axes.left - 10, y(tick));
    }

    const labelCount = width < 460 ? 4 : 7;
    for (let i = 0; i < labelCount; i += 1) {
      const point = points[Math.round(i * (points.length - 1) / (labelCount - 1))];
      ctx.textAlign = i === 0 ? "left" : i === labelCount - 1 ? "right" : "center";
      ctx.fillText(point.label, x(point), height - 10);
    }

    if (points[0].low !== undefined && points[0].high !== undefined) {
      ctx.beginPath();
      points.forEach((point) => ctx.lineTo(x(point), y(point.high!)));
      [...points].reverse().forEach((point) => ctx.lineTo(x(point), y(point.low!)));
      ctx.closePath();
      ctx.fillStyle = "#dcefeb";
      ctx.fill();
    }

    const drawLine = (key: "primary" | "secondary", color: string, dashed = false) => {
      ctx.beginPath();
      points.forEach((point) => ctx.lineTo(x(point), y(point[key]!)));
      ctx.strokeStyle = color;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = dashed ? 1.9 : 2.3;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const primaryColor = axisFormat === "money" && !secondaryLabel ? teal : navy;
    if (axisFormat === "money" && !secondaryLabel && points[0].low === undefined) {
      const fill = ctx.createLinearGradient(0, axes.top, 0, chartBottom);
      fill.addColorStop(0, "#d2eae4");
      fill.addColorStop(1, "#f8fbfa");
      ctx.beginPath();
      points.forEach((point) => ctx.lineTo(x(point), y(point.primary)));
      ctx.lineTo(x(points[points.length - 1]), y(0));
      ctx.lineTo(x(points[0]), y(0));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (secondaryLabel) drawLine("secondary", teal, true);
    drawLine("primary", primaryColor);

    for (const point of points) {
      if (!showPoints && !point.flagged) continue;
      ctx.beginPath();
      ctx.arc(x(point), y(point.primary), 3.5, 0, 2 * Math.PI);
      ctx.fillStyle = point.flagged ? "#fff" : primaryColor;
      ctx.fill();
      if (point.flagged) {
        ctx.strokeStyle = "#a16827";
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }

    if (annotation && width >= 510 && annotation.index >= 0) {
      const annotationPoint = points[annotation.index];
      const center = x(annotationPoint);
      ctx.strokeStyle = "#779295";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(center, axes.top - 3);
      ctx.lineTo(center, chartBottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = "center";
      ctx.fillStyle = "#eef5f3";
      ctx.fillRect(center - 29, 0, 58, 18);
      ctx.fillStyle = "#37625f";
      ctx.fillText(annotation.label, center, 9);
    }

    for (const marker of markers ?? []) {
      const cx = x(marker);
      const cy = y(marker.value);
      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, 2 * Math.PI);
      ctx.fillStyle = marker.series === "primary" ? primaryColor : teal;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#fff";
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.fillText(marker.label, cx, cy - 12);
    }

    if (selectedPoint) {
      const center = x(selectedPoint);
      ctx.beginPath();
      ctx.moveTo(center, axes.top);
      ctx.lineTo(center, chartBottom);
      ctx.strokeStyle = "#83aaa8";
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(center, y(selectedPoint.primary), 4.5, 0, 2 * Math.PI);
      ctx.fillStyle = selectedPoint.flagged ? "#fff" : primaryColor;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = selectedPoint.flagged ? "#a16827" : "#fff";
      ctx.stroke();
    }
  }, [annotation, axisFormat, end, markers, plotWidth, points, secondaryLabel, selectedPoint, showPoints, size, start]);

  const format = (value: number) => axisFormat === "money"
    ? `${(value / 10_000).toFixed(1)} 万元`
    : `${value.toLocaleString("zh-CN")} 件`;

  return (
    <div
      ref={frame}
      className="plot"
      aria-label={`${ariaLabel}，聚焦后可用左右方向键查看数据`}
      role="group"
      tabIndex={0}
      onFocus={() => setActive(highlight ?? 0)}
      onBlur={() => setActive(undefined)}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        if (event.key === "Home") setActive(0);
        else if (event.key === "End") setActive(points.length - 1);
        else setActive((index) => Math.max(0, Math.min(points.length - 1, (index ?? 0) + (event.key === "ArrowLeft" ? -1 : 1))));
      }}
      onPointerMove={(event) => {
        const cursor = event.clientX - event.currentTarget.getBoundingClientRect().left;
        const nearest = points.reduce((best, point, index) => Math.abs(getX(point) - cursor) < Math.abs(getX(points[best]) - cursor) ? index : best, 0);
        setActive(nearest);
      }}
      onPointerLeave={() => setActive(undefined)}
    >
      <canvas ref={surface} aria-hidden />
      {active !== undefined && selectedPoint && (
        <div className="plot-tooltip" role="status" style={{ left: Math.max(4, Math.min(getX(selectedPoint) + 11, size.width - 158)) }}>
          <b>{selectedPoint.label}</b>
          <span>{primaryLabel} <strong>{format(selectedPoint.primary)}</strong></span>
          {selectedPoint.secondary !== undefined && <span>{secondaryLabel} <strong>{format(selectedPoint.secondary)}</strong></span>}
          {selectedPoint.flagged && <span>优惠超过以往最大</span>}
        </div>
      )}
    </div>
  );
}
