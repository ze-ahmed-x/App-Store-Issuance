import { useMemo } from 'react';
import { code128Widths, layoutLabel, type LabelSettings, type PrintJob } from '@depot/core';
import { encode } from 'uqr';

/** Drawn from the same layout that is sent to the printer. */
export function LabelPreview({ job, settings }: { job: PrintJob; settings: LabelSettings }) {
  const layout = useMemo(() => layoutLabel(job, settings), [job, settings]);
  return (
    <svg
      className="label-preview"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={`Label ${job.label.label_seq}${job.reprint ? ', marked REPRINT' : ''}`}
    >
      {layout.boxes.map((b, i) => {
        if (b.kind === 'text') {
          return (
            <text key={i} x={b.x} y={b.y + b.size * 0.82} fontSize={b.size} fontWeight={b.bold ? 700 : 500}>
              {b.text}
            </text>
          );
        }
        if (b.kind === 'qr') return <Qr key={i} x={b.x} y={b.y} module={b.module} data={b.data} />;
        return <Bars key={i} x={b.x} y={b.y} module={b.module} height={b.height} data={b.data} />;
      })}
    </svg>
  );
}

function Bars({ x, y, module, height, data }: { x: number; y: number; module: number; height: number; data: string }) {
  const path = useMemo(() => {
    let d = '';
    let at = x;
    code128Widths(data).forEach((modules, i) => {
      const width = modules * module;
      if (i % 2 === 0) d += `M${at} ${y}h${width}v${height}h${-width}z`;
      at += width;
    });
    return d;
  }, [x, y, module, height, data]);
  return <path d={path} shapeRendering="crispEdges" />;
}

function Qr({ x, y, module, data }: { x: number; y: number; module: number; data: string }) {
  const path = useMemo(() => {
    const { data: rows } = encode(data, { ecc: 'M', border: 0 });
    let d = '';
    rows.forEach((row, r) =>
      row.forEach((dark, c) => {
        if (dark) d += `M${x + c * module} ${y + r * module}h${module}v${module}h${-module}z`;
      }),
    );
    return d;
  }, [x, y, module, data]);
  return <path d={path} shapeRendering="crispEdges" />;
}
