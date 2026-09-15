import { useState, type ReactNode } from 'react'

interface Props {
  label?: string
  children: ReactNode
  /** Start open (rare - usually collapsed) */
  defaultOpen?: boolean
}

/** Collapsed advanced settings - recommended path stays outside. */
export default function MoreOptions({
  label = 'More options',
  children,
  defaultOpen = false
}: Props): JSX.Element {
  const [open, setOpen] = useState(defaultOpen)

  return (
    <div className={`more-options${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="more-options-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="more-options-arrow" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        {label}
      </button>
      {open ? <div className="more-options-body">{children}</div> : null}
    </div>
  )
}
