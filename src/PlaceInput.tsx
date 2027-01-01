import { useEffect, useId, useRef, useState } from 'react';
import { searchPlaces } from './api';
import type { Place } from './types';

interface Props {
  label: string;
  placeholder: string;
  value: Place | null;
  /** What is typed while no place is chosen. */
  text: string;
  near: { lat: number; lon: number };
  onChange: (p: Place | null, text: string) => void;
}

export default function PlaceInput({ label, placeholder, value, text, near, onChange }: Props) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<Place[]>([]);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState('');
  const nearRef = useRef(near);
  nearRef.current = near;
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    setNote('');
    if (value || !focused || text.trim().length < 2) {
      setResults([]);
      return;
    }
    const abort = new AbortController();
    searchPlaces(text, nearRef.current, abort.signal).then(
      (found) => {
        if (abort.signal.aborted) return;
        setResults(found);
        setActive(0);
        setNote(found.length || text.trim().length < 4 ? '' : 'No matches. Check the spelling, or try a street address.');
      },
      () => {
        if (abort.signal.aborted) return;
        setResults([]);
        setNote('No matches. Check the spelling, or try a street address.');
      },
    );
    return () => abort.abort();
  }, [text, value, focused]);

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (p: Place) => onChange(p, '');
  const open = focused && results.length > 0;
  return (
    <div className="place">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder={placeholder}
        value={value?.name ?? text}
        onFocus={(e) => {
          setFocused(true);
          e.target.select();
        }}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setFocused(true);
          onChange(null, e.target.value);
        }}
        onKeyDown={(e) => {
          if (!open) return;
          const n = results.length;
          if (e.key === 'ArrowDown') setActive((active + 1) % n);
          else if (e.key === 'ArrowUp') setActive((active + n - 1) % n);
          else if (e.key === 'Enter') pick(results[active]);
          else if (e.key === 'Escape') setFocused(false);
          else return;
          e.preventDefault();
        }}
      />
      {open && (
        <ul ref={list} role="listbox" id={`${id}-list`} aria-label={`${label} suggestions`}>
          {results.map((p, i) => (
            <li
              key={i}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(p)}
            >
              <span>{p.name}</span>
              <small>{p.detail}</small>
            </li>
          ))}
        </ul>
      )}
      {note && <p className="note" role="status">{note}</p>}
    </div>
  );
}
