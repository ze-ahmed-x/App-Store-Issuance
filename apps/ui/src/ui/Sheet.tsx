import { useEffect, useRef, type ReactNode } from 'react';

/** A modal panel: at the side on a wide screen, over the whole screen on a narrow one. */
export function Sheet(props: {
  title: string;
  wide?: boolean;
  small?: boolean;
  /** Blocks closing while something must not be interrupted. */
  busy?: boolean;
  footer?: ReactNode;
  children: ReactNode;
  onClose(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  const close = () => {
    if (!props.busy) props.onClose();
  };
  const shape = props.small ? 'sheet sheet-small' : props.wide ? 'sheet sheet-wide' : 'sheet';
  return (
    <dialog
      ref={ref}
      className={shape}
      aria-label={props.title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="sheet-body">
        <header className="sheet-head">
          <h2>{props.title}</h2>
          <button type="button" className="btn btn-quiet" onClick={close} disabled={props.busy}>
            Close
          </button>
        </header>
        <div className="sheet-scroll">{props.children}</div>
        {props.footer && <footer className="sheet-foot">{props.footer}</footer>}
      </div>
    </dialog>
  );
}
