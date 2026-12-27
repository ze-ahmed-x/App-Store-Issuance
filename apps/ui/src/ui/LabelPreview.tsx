import { useMemo } from 'react';
import { layoutLabel, type LabelSettings, type PrintJob } from '@depot/core';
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
        const width = ((b.data.length + 3) * 11 + 2) * b.module;
        return (
          <g key={i}>
            <rect x={b.x} y={b.y} width={width} height={b.height} fill="none" stroke="currentColor" strokeWidth={2} />
            <text x={b.x + width / 2} y={b.y + b.height / 2 + 8} fontSize={24} textAnchor="middle">
              Code 128: {b.data}
            </text>
          </g>
        );
      })}
    </svg>
  );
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
