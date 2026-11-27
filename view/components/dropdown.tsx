"use client";

import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

export type DropdownOption<T extends string = string> = { value: T; label: string; detail?: string };

type Props<T extends string> = {
  id?: string;
  label: string;
  options: readonly DropdownOption<T>[];
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
} & (
  | { multiple?: false; value: T | ""; onChange: (value: T) => void }
  | { multiple: true; value: readonly T[]; onChange: (values: T[]) => void }
);

export function Dropdown<T extends string>(props: Props<T>) {
  const { id, label, options, placeholder = "请选择", searchPlaceholder, disabled, multiple } = props;
  const base = useId();
  const listId = `${base}-options`;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const term = query.trim().toLocaleLowerCase();
  const visible = options.filter((option) => !term || `${option.label} ${option.value} ${option.detail ?? ""}`.toLocaleLowerCase().includes(term));
  const activeIndex = Math.min(active, visible.length - 1);
  const activeId = activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined;
  const selectedValues = props.multiple ? props.value : props.value ? [props.value] : [];
  const selected = multiple && selectedValues.length > 0
    ? `已选 ${selectedValues.length} 个商品`
    : options.find((option) => option.value === selectedValues[0])?.label ?? (selectedValues[0] || placeholder);

  useEffect(() => {
    if (!open) return;
    const field = search.current ?? list.current;
    field?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  useEffect(() => {
    const option = open && activeId ? document.getElementById(activeId) : null;
    const menu = list.current;
    if (!option || !menu) return;
    const item = option.getBoundingClientRect();
    const viewport = menu.getBoundingClientRect();
    if (item.bottom > viewport.bottom) menu.scrollTop += item.bottom - viewport.bottom;
    else if (item.top < viewport.top) menu.scrollTop -= viewport.top - item.top;
  }, [open, activeId]);

  function show(fromEnd = false) {
    if (disabled || open) return;
    const selectedIndex = options.findIndex((option) => selectedValues.includes(option.value));
    setQuery("");
    setActive(selectedIndex < 0 ? (fromEnd ? Math.max(0, options.length - 1) : 0) : selectedIndex);
    setOpen(true);
  }

  function closeMenu() {
    setOpen(false);
    trigger.current?.focus();
  }

  function select(option: DropdownOption<T>) {
    if (props.multiple) {
      const next = props.value.includes(option.value)
        ? props.value.filter((value) => value !== option.value)
        : [...props.value, option.value];
      props.onChange(next);
      return;
    }
    props.onChange(option.value);
    closeMenu();
  }

  function menuKey(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (visible[activeIndex]) select(visible[activeIndex]);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActive(Math.max(0, Math.min(activeIndex + direction, visible.length - 1)));
    }
  }

  return (
    <div ref={root} className="dropdown" onBlur={(event) => {
      if (event.relatedTarget instanceof Node && !root.current?.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button ref={trigger} id={id} className="dropdown-trigger" type="button" disabled={disabled}
        aria-label={`${label}，${selected}`} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => open ? setOpen(false) : show()}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show(event.key === "ArrowUp");
          }
        }}>
        <span className={selectedValues.length > 0 ? "" : "dropdown-placeholder"}>{selected}</span>
        <ChevronDown size={15} aria-hidden />
      </button>
      {open && (
        <div className="dropdown-popover">
          {searchPlaceholder && (
            <div className="dropdown-search">
              <Search size={15} aria-hidden />
              <input ref={search} role="combobox" aria-label={searchPlaceholder} aria-autocomplete="list"
                aria-controls={listId} aria-expanded aria-activedescendant={activeId} maxLength={150}
                placeholder={searchPlaceholder} value={query} onKeyDown={menuKey}
                onChange={(event) => { setQuery(event.target.value); setActive(0); }} />
            </div>
          )}
          <div className="dropdown-options" ref={list} id={listId} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined}
            tabIndex={searchPlaceholder ? -1 : 0} aria-activedescendant={searchPlaceholder ? undefined : activeId}
            onKeyDown={searchPlaceholder ? undefined : menuKey}>
            {visible.map((option, index) => (
              <div id={`${listId}-${index}`} role="option" key={option.value} className="dropdown-option"
                data-active={index === activeIndex} aria-selected={selectedValues.includes(option.value)}
                onPointerMove={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()} onClick={() => select(option)}>
                <span><b>{option.label}</b>{option.detail && <small>{option.detail}</small>}</span>
                {multiple
                  ? <span className="dropdown-checkbox" aria-hidden>{selectedValues.includes(option.value) && <Check size={13} />}</span>
                  : selectedValues.includes(option.value) && <Check size={15} aria-hidden />}
              </div>
            ))}
          </div>
          {visible.length === 0 && <p className="dropdown-empty" role="status">没有找到匹配选项</p>}
          {multiple && <div className="dropdown-footer"><span aria-live="polite">已选 {selectedValues.length} 个</span><button type="button" className="button quiet" onClick={closeMenu}>完成</button></div>}
        </div>
      )}
    </div>
  );
}
