import * as React from 'react';
import { cn } from '../../lib/cn';

export interface ComboOption {
  value: string;
  label: string;
  /** Secondary line, e.g. a code system or strength. */
  hint?: string;
}

/**
 * Searchable single-select following the WAI-ARIA combobox pattern (list autocomplete).
 * Options come from the caller — either a fixed list or `onSearch` results from the server.
 * Free text is never accepted as a value: the user must pick an option (coded entry).
 */
export function Combobox({
  id,
  options,
  value,
  onChange,
  onSearch,
  placeholder,
  emptyText = 'No matches',
  loading,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
}: {
  id: string;
  options: readonly ComboOption[];
  value: ComboOption | null;
  onChange: (v: ComboOption | null) => void;
  /** Called with the typed query (debounce in the caller); omit to filter `options` locally. */
  onSearch?: (query: string) => void;
  placeholder?: string;
  emptyText?: string;
  loading?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}) {
  const [query, setQuery] = React.useState(value?.label ?? '');
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const listId = `${id}-listbox`;

  const [prevValue, setPrevValue] = React.useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setQuery(value?.label ?? '');
  }

  const shown = React.useMemo(() => {
    if (onSearch) return options;
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query, onSearch]);

  const choose = (o: ComboOption) => {
    onChange(o);
    setQuery(o.label);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, shown.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && open && shown[active]) {
      e.preventDefault();
      choose(shown[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setQuery(value?.label ?? '');
    }
  };

  return (
    <div className="relative">
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? `${id}-opt-${active}` : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        autoComplete="off"
        value={query}
        placeholder={placeholder}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
          if (value) onChange(null);
          onSearch?.(e.target.value);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className={cn(
          'w-full rounded-xl border border-gray-400 bg-white px-3 py-2 text-sm text-gray-900 min-h-[44px]',
          'placeholder:text-gray-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700',
          'aria-[invalid=true]:border-red-700',
        )}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-gray-200 bg-white py-1 shadow-lg"
        >
          {loading && <li className="px-3 py-2 text-sm text-gray-600">Searching…</li>}
          {!loading && shown.length === 0 && <li className="px-3 py-2 text-sm text-gray-600">{emptyText}</li>}
          {!loading &&
            shown.map((o, i) => (
              <li
                key={o.value}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={value?.value === o.value}
                // mousedown, not click: keeps focus in the input so blur does not close first.
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(o);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  'cursor-pointer px-3 py-2 text-sm min-h-[44px] flex flex-col justify-center',
                  i === active ? 'bg-teal-50 text-gray-900' : 'text-gray-900',
                )}
              >
                <span>{o.label}</span>
                {o.hint && <span className="text-xs text-gray-600">{o.hint}</span>}
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
