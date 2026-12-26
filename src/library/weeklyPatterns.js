// Generic weekly shapes a modeller can start from.
//
// These are shapes, not data about any real place: the numbers are round placeholders that
// are meant to be scaled or edited. Nothing here names a site, a service or a source.
// Applying one copies its periods into the model; nothing stays linked.
// kind "arrivals": arrivals per hour. kind "staff": people (whole numbers) on duty.
// `defaultCapacity` is the value for every hour not covered by a period.

const MON_FRI = [1, 2, 3, 4, 5];
const WEEKEND = [6, 7];
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const span = (days, start, end, capacity) => days.map(dayOfWeek => ({ dayOfWeek, start, end, capacity }));

export const WEEKLY_PATTERN_LIBRARY = Object.freeze([
  {
    id: "arrivals-busy-days",
    kind: "arrivals",
    name: "Busy daytime, quiet nights",
    description: "Weekdays are busiest from 08:00 to 20:00, weekends are lighter in the daytime, and nights are quiet.",
    source: "",
    assumptions: "Placeholder numbers: 12 an hour on weekday days, 8 on weekend days, 3 at night. Scale them to your own.",
    defaultCapacity: 3,
    periods: [...span(MON_FRI, "08:00", "20:00", 12), ...span(WEEKEND, "09:00", "18:00", 8)],
  },
  {
    id: "arrivals-two-peaks",
    kind: "arrivals",
    name: "Morning and evening peaks",
    description: "Weekdays have a morning peak, a calmer middle of the day and an evening peak. Weekends are a gentle midday hump.",
    source: "",
    assumptions: "Placeholder numbers: 14 an hour at the peaks, 6 between them, 1 overnight. Scale them to your own.",
    defaultCapacity: 1,
    periods: [
      ...span(MON_FRI, "07:00", "10:00", 14),
      ...span(MON_FRI, "10:00", "16:00", 6),
      ...span(MON_FRI, "16:00", "19:00", 14),
      ...span(WEEKEND, "10:00", "16:00", 5),
    ],
  },
  {
    id: "arrivals-office-hours",
    kind: "arrivals",
    name: "Weekday office hours",
    description: "Work arrives from 09:00 to 17:00, Monday to Friday, and not at all outside those hours.",
    source: "",
    assumptions: "Placeholder number: 10 an hour. Scale it to your own.",
    defaultCapacity: 0,
    periods: span(MON_FRI, "09:00", "17:00", 10),
  },
  {
    id: "arrivals-steady",
    kind: "arrivals",
    name: "Steady all week",
    description: "The same arrival rate every hour of every day. A neutral starting point before you add peaks.",
    source: "",
    assumptions: "Placeholder number: 6 an hour. Scale it to your own.",
    defaultCapacity: 6,
    periods: span(EVERY_DAY, "00:00", "23:59", 6),
  },
  {
    id: "staff-three-shift",
    kind: "staff",
    name: "Three-shift cover",
    description: "Every day: an early shift from 07:00 to 15:00, a late shift from 15:00 to 23:00 and a smaller night shift.",
    source: "",
    assumptions: "Placeholder numbers: 4 people on the early shift, 3 on the late shift, 2 at night. Edit them to your own.",
    defaultCapacity: 0,
    periods: [
      ...span(EVERY_DAY, "00:00", "07:00", 2),
      ...span(EVERY_DAY, "07:00", "15:00", 4),
      ...span(EVERY_DAY, "15:00", "23:00", 3),
      ...span(EVERY_DAY, "23:00", "23:59", 2),
    ],
  },
  {
    id: "staff-day-night",
    kind: "staff",
    name: "Day and night shifts",
    description: "Every day: a full day team from 08:00 to 20:00 and a smaller team overnight.",
    source: "",
    assumptions: "Placeholder numbers: 4 people by day, 2 overnight. Edit them to your own.",
    defaultCapacity: 0,
    periods: [
      ...span(EVERY_DAY, "00:00", "08:00", 2),
      ...span(EVERY_DAY, "08:00", "20:00", 4),
      ...span(EVERY_DAY, "20:00", "23:59", 2),
    ],
  },
  {
    id: "staff-weekday-office",
    kind: "staff",
    name: "Weekday office hours",
    description: "Staff are on duty from 09:00 to 17:00, Monday to Friday, and nobody is on duty outside those hours.",
    source: "",
    assumptions: "Placeholder number: 3 people. Edit it to your own.",
    defaultCapacity: 0,
    periods: span(MON_FRI, "09:00", "17:00", 3),
  },
  {
    id: "staff-reduced-weekend",
    kind: "staff",
    name: "Full weekdays, reduced weekends",
    description: "A full team from 08:00 to 20:00 on weekdays and a smaller team at the same hours on weekends.",
    source: "",
    assumptions: "Placeholder numbers: 4 people on weekdays, 2 at weekends. Edit them to your own.",
    defaultCapacity: 0,
    periods: [...span(MON_FRI, "08:00", "20:00", 4), ...span(WEEKEND, "08:00", "20:00", 2)],
  },
]);
