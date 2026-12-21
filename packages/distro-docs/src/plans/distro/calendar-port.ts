// SPDX-License-Identifier: Apache-2.0
import type { CalendarPort, ObjectRecord } from '@tano.page/protocol';
import { parseCalendar } from '../sync/ical';
import { hasEventTime } from '../calendar';

export function parseInvitation(ics: string, records: readonly ObjectRecord[]): ReturnType<CalendarPort['parse']> {
  const event = parseCalendar(ics, 'calendar').items[0]?.value;
  if (event) return { ...event, conflicts: findOverlappingEvents(records, event.start, event.end) };
}

export function findOverlappingEvents(
  records: readonly ObjectRecord[],
  startIso?: string,
  endIso?: string,
): ObjectRecord[] {
  if (!startIso || !endIso) return [];
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  return records.filter((record) => {
    if (record.object.archived || !hasEventTime(record)) return false;
    const from = Date.parse(String(record.object.properties.start));
    const to = Date.parse(String(record.object.properties.end));
    return from < end && to > start;
  });
}

