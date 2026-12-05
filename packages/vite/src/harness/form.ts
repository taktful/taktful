import { html } from '@taktful/core';
import { PLACEHOLDER_SIZES, placeholderPath } from '../dev-paths.ts';
import {
  fillImagePaths,
  hasImagePath,
  type WalkSchema,
} from './image-paths.ts';

/** The parts of a GDD property schema the form reads. */
interface PropertySchema {
  type?: string;
  gddType?: string;
  gddOptions?: { labels?: Record<string, string> };
  enum?: (string | number)[];
  label?: string;
  title?: string;
  description?: string;
  order?: number;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  default?: unknown;
  examples?: unknown[];
  properties?: Record<string, WalkSchema>;
  items?: WalkSchema | WalkSchema[];
}

export interface ObjectSchema {
  properties?: Record<string, PropertySchema>;
}

interface Field {
  key: string;
  /** `unset`: nothing written, so left out of the data, and not an error. */
  read(): { value: unknown } | { error: string } | { unset: true };
  /**
   * Shows a value, for the fields a placeholder picture or an example can
   * go in: text and JSON.
   */
  write?(value: unknown): void;
  /** write() puts the value in as JSON (a string with its quotes). */
  json?: boolean;
}

export interface DataForm {
  element: HTMLElement;
  /**
   * The form's values; fields that do not parse are left out and marked,
   * and JSON fields left empty are left out.
   */
  read(): Record<string, unknown>;
}

const ordered = (schema: ObjectSchema) =>
  Object.entries(schema.properties ?? {}).sort(
    ([, a], [, b]) =>
      (a.order ?? Number.POSITIVE_INFINITY) -
      (b.order ?? Number.POSITIVE_INFINITY)
  );

function input(
  id: string,
  key: string,
  prop: PropertySchema,
  value: unknown,
  onChange: () => void
): { control: HTMLElement; field: Field } {
  const { type, gddType } = prop;

  if (prop.enum) {
    const labels = prop.gddOptions?.labels ?? {};
    const select = html`<select id=${id}>
      ${prop.enum.map(
        (v) =>
          html`<option value=${String(v)} selected=${v === value}>
            ${(Object.hasOwn(labels, String(v)) ? labels[String(v)] : undefined) ?? String(v)}
          </option>`
      )}
    </select>` as HTMLSelectElement;
    select.addEventListener('change', onChange);
    return {
      control: select,
      field: {
        key,
        read: () => ({
          value: type === 'string' ? select.value : Number(select.value),
        }),
      },
    };
  }

  if (type === 'boolean') {
    const box = html`<input id=${id} type="checkbox" />` as HTMLInputElement;
    box.checked = value === true;
    box.addEventListener('change', onChange);
    return {
      control: box,
      field: { key, read: () => ({ value: box.checked }) },
    };
  }

  if (type === 'number' || type === 'integer') {
    const number = html`<input
      id=${id}
      type="number"
      min=${prop.minimum}
      max=${prop.maximum}
      step=${type === 'integer' ? 1 : gddType === 'percentage' ? 0.01 : 'any'}
    />` as HTMLInputElement;
    number.value = String(value ?? '');
    number.addEventListener('input', onChange);
    return {
      control: number,
      field: {
        key,
        read: () =>
          number.value === '' || !Number.isFinite(number.valueAsNumber)
            ? { error: 'not a number' }
            : { value: number.valueAsNumber },
      },
    };
  }

  if (type === 'string' && gddType?.startsWith('color-rrggbb')) {
    const alpha = gddType === 'color-rrggbbaa';
    const text = html`<input
      id=${id}
      type="text"
      spellcheck="false"
    />` as HTMLInputElement;
    const picker = html`<input
      type="color"
      aria-label="Pick"
    />` as HTMLInputElement;
    text.value = String(value ?? '');
    picker.value = text.value.slice(0, 7);
    picker.addEventListener('input', () => {
      text.value = picker.value + (alpha ? text.value.slice(7, 9) || 'ff' : '');
      onChange();
    });
    text.addEventListener('input', () => {
      if (/^#[0-9a-f]{6}/i.test(text.value))
        picker.value = text.value.slice(0, 7);
      onChange();
    });
    return {
      control: html`<div class="color">${picker}${text}</div>`,
      field: { key, read: () => ({ value: text.value }) },
    };
  }

  if (type === 'string') {
    const multi = gddType?.startsWith('multi-line');
    const text = (
      multi
        ? html`<textarea id=${id} rows="3"></textarea>`
        : html`<input id=${id} type="text" />`
    ) as HTMLInputElement | HTMLTextAreaElement;
    text.value = String(value ?? '');
    if (prop.maxLength !== undefined) text.maxLength = prop.maxLength;
    text.addEventListener('input', onChange);
    return {
      control: text,
      field: {
        key,
        read: () => ({ value: text.value }),
        write: (next) => (text.value = String(next ?? '')),
      },
    };
  }

  // Arrays and objects: JSON.
  const json = html`<textarea
    id=${id}
    class="json"
    rows="6"
    spellcheck="false"
  ></textarea>` as HTMLTextAreaElement;
  // No value and no default: empty, and left out of the data until
  // something is written. A null in the data is a value: it puts a
  // top-level field back to its default, or clears it (issue 1, item 112).
  const shown = value === undefined ? prop.default : value;
  json.value = shown === undefined ? '' : JSON.stringify(shown, null, 2);
  json.placeholder = 'Not set: left out of the data';
  json.addEventListener('input', onChange);
  return {
    control: json,
    field: {
      key,
      read: () => {
        if (json.value.trim() === '') return { unset: true };
        try {
          return { value: JSON.parse(json.value) as unknown };
        } catch {
          return { error: 'not valid JSON' };
        }
      },
      write: (next) => (json.value = JSON.stringify(next ?? null, null, 2)),
      json: true,
    },
  };
}

/**
 * A menu of placeholder pictures for a field that is a GDD image-path or
 * holds some, at any depth (a JSON textarea for an object or an array):
 * picking a size puts the picture's URL in every image-path of the field,
 * then tells the form, as an edit does. The URL is absolute, so a graphic
 * that checks for an http URL takes it; the dev server draws the picture.
 */
function placeholderMenu(
  prop: PropertySchema,
  field: Field,
  name: string,
  onChange: () => void
): HTMLElement {
  const menu = html`<select
    class="placeholder"
    aria-label=${`Placeholder picture for ${name}`}
  >
    <option value="">Placeholder picture…</option>
    ${PLACEHOLDER_SIZES.map(
      ({ width, height, label }) =>
        html`<option value=${`${width}x${height}`}>
          ${width}×${height} (${label})
        </option>`
    )}
  </select>` as HTMLSelectElement;
  menu.addEventListener('change', () => {
    const size = menu.value;
    menu.value = '';
    const current = field.read();
    // JSON that does not parse is left for the user to mend.
    if (!size || 'error' in current) return;
    const [width, height] = size.split('x').map(Number) as [number, number];
    const url = new URL(placeholderPath(width, height), location.origin).href;
    const value = 'value' in current ? current.value : undefined;
    field.write?.(fillImagePaths(prop, value, url));
    onChange();
  });
  return menu;
}

/**
 * An example as a menu item, as picking it writes it in the field: in a
 * text field the text as it is, in a JSON field JSON on one line (a string
 * with its quotes, so "5" and 5 differ).
 */
function exampleLabel(example: unknown, json: boolean): string {
  const text = json
    ? (JSON.stringify(example ?? null) ?? '')
    : String(example ?? '');
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/**
 * A menu of the field's examples (JSON Schema's `examples`): picking one
 * puts it in the field, then tells the form, as an edit does.
 */
function exampleMenu(
  examples: unknown[],
  field: Field,
  name: string,
  onChange: () => void
): HTMLElement {
  const json = field.json === true;
  const menu = html`<select class="example" aria-label=${`Example for ${name}`}>
    <option value="">Example…</option>
    ${examples.map(
      (example, i) =>
        html`<option value=${String(i)}>${exampleLabel(example, json)}</option>`
    )}
  </select>` as HTMLSelectElement;
  menu.addEventListener('change', () => {
    const picked = menu.value;
    menu.value = '';
    if (picked === '') return;
    field.write?.(examples[Number(picked)]);
    onChange();
  });
  return menu;
}

/** A form for the top-level properties of a GDD schema. */
export function buildForm(
  schema: ObjectSchema,
  values: Record<string, unknown>,
  onChange: () => void,
  /** Keeps the ids of several forms on one page apart. */
  idPrefix = 'field'
): DataForm {
  // Each field with its row, kept rather than looked up by key: a key may
  // be any string ('a"b' would break a selector).
  const fields: { field: Field; row: HTMLElement }[] = [];
  const rows = ordered(schema).map(([key, prop]) => {
    const id = `${idPrefix}-${key}`;
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    const { control, field } = input(id, key, prop, value, onChange);
    const name = prop.label ?? prop.title ?? key;
    const row = html`<div class="field" data-key=${key}>
      <label for=${id}>
        ${name}${
          prop.gddType && html`<span class="hint">${prop.gddType}</span>`
        }
      </label>
      ${control}
      ${field.write && hasImagePath(prop) && placeholderMenu(prop, field, name, onChange)}
      ${
        field.write &&
        Array.isArray(prop.examples) &&
        prop.examples.length > 0 &&
        exampleMenu(prop.examples, field, name, onChange)
      }
      ${prop.description && html`<p class="hint">${prop.description}</p>`}
    </div>` as HTMLElement;
    fields.push({ field, row });
    return row;
  });
  const element = html`<div class="form">${rows}</div>`;

  return {
    element,
    read() {
      const entries: [string, unknown][] = [];
      for (const { field, row } of fields) {
        const result = field.read();
        row.classList.toggle('invalid', 'error' in result);
        if ('value' in result) entries.push([field.key, result.value]);
      }
      // From entries: a field named "__proto__" is a field.
      return Object.fromEntries(entries);
    },
  };
}
