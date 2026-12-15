// The "On a day of the month" group in the Repeats menus (card editor, New / Edit habit): "Every month on
// the 2nd Tuesday", "…the last Friday" for the date picked, the last weekday and the last day.

import { monthlyChoices } from './shared/recur.js';

/** Fill `select`'s [data-monthly] group for `date` (YYYY-MM-DD or ''). A choice already made stays, even when the date changes. */
export function fillMonthly(select, date) {
  const group = select.querySelector('[data-monthly]'), picked = select.value;
  const had = [...group.children].find((o) => o.value === picked);
  const list = monthlyChoices(date);
  if (had && !list.some((c) => c.value === picked)) list.unshift({ value: picked, label: had.textContent });
  group.replaceChildren(...list.map((c) => new Option(c.label, c.value)));
  if (had) select.value = picked;
}
