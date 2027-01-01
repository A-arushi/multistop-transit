import { useEffect, useId, useRef, useState } from 'react';
import { searchPlaces } from './api';
import type { Place } from './types';

interface Props {
  label: string;
  placeholder: string;
  value: Place | null;
  near: { lat: number; lon: number };
  onChange: (p: Place | null) => void;
}

export default function PlaceInput({ label, placeholder, value, near, onChange }: Props) {
  const id = useId();
  const [text, setText] = useState(value?.name ?? '');
  const [results, setResults] = useState<Place[] | null>(null);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState('');
  const nearRef = useRef(near);
  nearRef.current = near;

  useEffect(() => {
    if (value) {
      setText(value.name);
      setResults(null);
      setNote('');
    }
  }, [value]);

  useEffect(() => {
    if (value || text.trim().length < 3) {
      setResults(null);
      setNote('');
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const found = await searchPlaces(text.trim(), nearRef.current, abort.signal);
        setResults(found);
        setActive(0);
        setNote(found.length ? '' : 'No matches. Try adding the city.');
      } catch (e) {
        if (!abort.signal.aborted) setNote((e as Error).message);
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [text, value]);

  const open = !!results?.length;
  return (
    <div
      className="place"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setResults(null);
      }}
    >
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (value) onChange(null);
        }}
        onKeyDown={(e) => {
          if (!open) return;
          const n = results.length;
          if (e.key === 'ArrowDown') setActive((active + 1) % n);
          else if (e.key === 'ArrowUp') setActive((active + n - 1) % n);
          else if (e.key === 'Enter') onChange(results[active]);
          else if (e.key === 'Escape') setResults(null);
          else return;
          e.preventDefault();
        }}
      />
      {open && (
        <ul role="listbox" id={`${id}-list`} aria-label={`${label} suggestions`}>
          {results.map((p, i) => (
            <li
              key={i}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => onChange(p)}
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
