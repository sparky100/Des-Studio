// Shipped weekly patterns a modeller can start from (reusable components, step 2).
// Each carries where it came from and what is assumed, and is shown before it is
// applied. Applying copies the periods into the model; nothing stays linked.
// kind "arrivals": arrivals per hour. kind "staff": people (whole numbers) on duty.
export const WEEKLY_PATTERN_LIBRARY = Object.freeze([
 {
  "id": "ae-arrivals-qeuh",
  "kind": "arrivals",
  "name": "A&E arrivals by hour, QEUH Glasgow",
  "description": "Patients arriving per hour, for each hour of the week, about 285 a day.",
  "source": "Public Health Scotland, Monthly A&E Activity and Waiting Times, \"When\" file, site G405H. 104,192 attendances, Nov 2025 to Oct 2026.",
  "assumptions": "Rounded to whole patients per hour (1,993 a week against 1,998 published). Needs a real-world start date on the model.",
  "defaultCapacity": 10,
  "periods": [
   {
    "dayOfWeek": 1,
    "start": "00:00",
    "end": "01:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 1,
    "start": "01:00",
    "end": "02:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 1,
    "start": "02:00",
    "end": "08:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 1,
    "start": "08:00",
    "end": "09:00",
    "capacity": 10
   },
   {
    "dayOfWeek": 1,
    "start": "09:00",
    "end": "10:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 1,
    "start": "10:00",
    "end": "11:00",
    "capacity": 22
   },
   {
    "dayOfWeek": 1,
    "start": "11:00",
    "end": "12:00",
    "capacity": 24
   },
   {
    "dayOfWeek": 1,
    "start": "12:00",
    "end": "13:00",
    "capacity": 21
   },
   {
    "dayOfWeek": 1,
    "start": "13:00",
    "end": "14:00",
    "capacity": 20
   },
   {
    "dayOfWeek": 1,
    "start": "14:00",
    "end": "15:00",
    "capacity": 19
   },
   {
    "dayOfWeek": 1,
    "start": "15:00",
    "end": "17:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 1,
    "start": "17:00",
    "end": "18:00",
    "capacity": 19
   },
   {
    "dayOfWeek": 1,
    "start": "18:00",
    "end": "19:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 1,
    "start": "19:00",
    "end": "22:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 1,
    "start": "22:00",
    "end": "23:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 1,
    "start": "23:00",
    "end": "23:59",
    "capacity": 9
   },
   {
    "dayOfWeek": 2,
    "start": "00:00",
    "end": "01:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 2,
    "start": "01:00",
    "end": "02:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 2,
    "start": "02:00",
    "end": "03:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 2,
    "start": "03:00",
    "end": "04:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 2,
    "start": "04:00",
    "end": "05:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 2,
    "start": "05:00",
    "end": "06:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 2,
    "start": "06:00",
    "end": "08:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 2,
    "start": "08:00",
    "end": "09:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 2,
    "start": "09:00",
    "end": "10:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 2,
    "start": "10:00",
    "end": "11:00",
    "capacity": 19
   },
   {
    "dayOfWeek": 2,
    "start": "11:00",
    "end": "12:00",
    "capacity": 20
   },
   {
    "dayOfWeek": 2,
    "start": "12:00",
    "end": "13:00",
    "capacity": 19
   },
   {
    "dayOfWeek": 2,
    "start": "13:00",
    "end": "15:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 2,
    "start": "15:00",
    "end": "16:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 2,
    "start": "16:00",
    "end": "17:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 2,
    "start": "17:00",
    "end": "19:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 2,
    "start": "19:00",
    "end": "20:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 2,
    "start": "20:00",
    "end": "22:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 2,
    "start": "22:00",
    "end": "23:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 2,
    "start": "23:00",
    "end": "23:59",
    "capacity": 10
   },
   {
    "dayOfWeek": 3,
    "start": "00:00",
    "end": "01:00",
    "capacity": 7
   },
   {
    "dayOfWeek": 3,
    "start": "01:00",
    "end": "02:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 3,
    "start": "02:00",
    "end": "03:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 3,
    "start": "03:00",
    "end": "05:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 3,
    "start": "05:00",
    "end": "08:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 3,
    "start": "08:00",
    "end": "09:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 3,
    "start": "09:00",
    "end": "10:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 3,
    "start": "10:00",
    "end": "12:00",
    "capacity": 19
   },
   {
    "dayOfWeek": 3,
    "start": "12:00",
    "end": "14:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 3,
    "start": "14:00",
    "end": "17:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 3,
    "start": "17:00",
    "end": "18:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 3,
    "start": "18:00",
    "end": "19:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 3,
    "start": "19:00",
    "end": "20:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 3,
    "start": "20:00",
    "end": "21:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 3,
    "start": "21:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 3,
    "start": "22:00",
    "end": "23:00",
    "capacity": 11
   },
   {
    "dayOfWeek": 3,
    "start": "23:00",
    "end": "23:59",
    "capacity": 10
   },
   {
    "dayOfWeek": 4,
    "start": "00:00",
    "end": "01:00",
    "capacity": 7
   },
   {
    "dayOfWeek": 4,
    "start": "01:00",
    "end": "02:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 4,
    "start": "02:00",
    "end": "03:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 4,
    "start": "03:00",
    "end": "05:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 4,
    "start": "05:00",
    "end": "07:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 4,
    "start": "07:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 4,
    "start": "08:00",
    "end": "09:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 4,
    "start": "09:00",
    "end": "10:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 4,
    "start": "10:00",
    "end": "11:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 4,
    "start": "11:00",
    "end": "12:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 4,
    "start": "12:00",
    "end": "13:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 4,
    "start": "13:00",
    "end": "14:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 4,
    "start": "14:00",
    "end": "15:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 4,
    "start": "15:00",
    "end": "16:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 4,
    "start": "16:00",
    "end": "18:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 4,
    "start": "18:00",
    "end": "19:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 4,
    "start": "19:00",
    "end": "20:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 4,
    "start": "20:00",
    "end": "21:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 4,
    "start": "21:00",
    "end": "22:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 4,
    "start": "22:00",
    "end": "23:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 4,
    "start": "23:00",
    "end": "23:59",
    "capacity": 11
   },
   {
    "dayOfWeek": 5,
    "start": "00:00",
    "end": "01:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 5,
    "start": "01:00",
    "end": "02:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 5,
    "start": "02:00",
    "end": "05:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 5,
    "start": "05:00",
    "end": "06:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 5,
    "start": "06:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 5,
    "start": "08:00",
    "end": "09:00",
    "capacity": 9
   },
   {
    "dayOfWeek": 5,
    "start": "09:00",
    "end": "10:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 5,
    "start": "10:00",
    "end": "11:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 5,
    "start": "11:00",
    "end": "12:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 5,
    "start": "12:00",
    "end": "13:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 5,
    "start": "13:00",
    "end": "14:00",
    "capacity": 19
   },
   {
    "dayOfWeek": 5,
    "start": "14:00",
    "end": "15:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 5,
    "start": "15:00",
    "end": "16:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 5,
    "start": "16:00",
    "end": "18:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 5,
    "start": "18:00",
    "end": "19:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 5,
    "start": "19:00",
    "end": "20:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 5,
    "start": "20:00",
    "end": "21:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 5,
    "start": "21:00",
    "end": "22:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 5,
    "start": "22:00",
    "end": "23:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 5,
    "start": "23:00",
    "end": "23:59",
    "capacity": 10
   },
   {
    "dayOfWeek": 6,
    "start": "00:00",
    "end": "02:00",
    "capacity": 7
   },
   {
    "dayOfWeek": 6,
    "start": "02:00",
    "end": "03:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 6,
    "start": "03:00",
    "end": "08:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 6,
    "start": "08:00",
    "end": "09:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 6,
    "start": "09:00",
    "end": "10:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 6,
    "start": "10:00",
    "end": "11:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 6,
    "start": "11:00",
    "end": "12:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 6,
    "start": "12:00",
    "end": "13:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 6,
    "start": "13:00",
    "end": "15:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 6,
    "start": "15:00",
    "end": "16:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 6,
    "start": "16:00",
    "end": "17:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 6,
    "start": "17:00",
    "end": "19:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 6,
    "start": "19:00",
    "end": "20:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 6,
    "start": "20:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 6,
    "start": "22:00",
    "end": "23:00",
    "capacity": 11
   },
   {
    "dayOfWeek": 6,
    "start": "23:00",
    "end": "23:59",
    "capacity": 10
   },
   {
    "dayOfWeek": 7,
    "start": "00:00",
    "end": "01:00",
    "capacity": 9
   },
   {
    "dayOfWeek": 7,
    "start": "01:00",
    "end": "02:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 7,
    "start": "02:00",
    "end": "03:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 7,
    "start": "03:00",
    "end": "05:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 7,
    "start": "05:00",
    "end": "06:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 7,
    "start": "06:00",
    "end": "08:00",
    "capacity": 5
   },
   {
    "dayOfWeek": 7,
    "start": "08:00",
    "end": "09:00",
    "capacity": 9
   },
   {
    "dayOfWeek": 7,
    "start": "09:00",
    "end": "10:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 7,
    "start": "10:00",
    "end": "11:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 7,
    "start": "11:00",
    "end": "13:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 7,
    "start": "13:00",
    "end": "15:00",
    "capacity": 18
   },
   {
    "dayOfWeek": 7,
    "start": "15:00",
    "end": "16:00",
    "capacity": 16
   },
   {
    "dayOfWeek": 7,
    "start": "16:00",
    "end": "17:00",
    "capacity": 17
   },
   {
    "dayOfWeek": 7,
    "start": "17:00",
    "end": "18:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 7,
    "start": "18:00",
    "end": "19:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 7,
    "start": "19:00",
    "end": "20:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 7,
    "start": "20:00",
    "end": "21:00",
    "capacity": 15
   },
   {
    "dayOfWeek": 7,
    "start": "21:00",
    "end": "23:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 7,
    "start": "23:00",
    "end": "23:59",
    "capacity": 10
   }
  ]
 },
 {
  "id": "ae-staff-triagenurse",
  "kind": "staff",
  "name": "A&E triage nurses by shift (assumed)",
  "description": "Triage nurses on duty for each hour of the week, as used in the QEUH A&E model.",
  "source": "Assumed for the QEUH A&E model; not published data.",
  "assumptions": "Every number and shift time is an assumption to check with the department.",
  "defaultCapacity": 3,
  "periods": [
   {
    "dayOfWeek": 1,
    "start": "00:00",
    "end": "08:00",
    "capacity": 2
   },
   {
    "dayOfWeek": 1,
    "start": "08:00",
    "end": "10:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 1,
    "start": "10:00",
    "end": "20:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 1,
    "start": "20:00",
    "end": "23:59",
    "capacity": 3
   },
   {
    "dayOfWeek": 2,
    "start": "00:00",
    "end": "08:00",
    "capacity": 2
   },
   {
    "dayOfWeek": 2,
    "start": "08:00",
    "end": "10:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 2,
    "start": "10:00",
    "end": "20:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 2,
    "start": "20:00",
    "end": "23:59",
    "capacity": 3
   },
   {
    "dayOfWeek": 3,
    "start": "00:00",
    "end": "08:00",
    "capacity": 2
   },
   {
    "dayOfWeek": 3,
    "start": "08:00",
    "end": "10:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 3,
    "start": "10:00",
    "end": "20:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 3,
    "start": "20:00",
    "end": "23:59",
    "capacity": 3
   },
   {
    "dayOfWeek": 4,
    "start": "00:00",
    "end": "08:00",
    "capacity": 2
   },
   {
    "dayOfWeek": 4,
    "start": "08:00",
    "end": "10:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 4,
    "start": "10:00",
    "end": "20:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 4,
    "start": "20:00",
    "end": "23:59",
    "capacity": 3
   },
   {
    "dayOfWeek": 5,
    "start": "00:00",
    "end": "08:00",
    "capacity": 2
   },
   {
    "dayOfWeek": 5,
    "start": "08:00",
    "end": "10:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 5,
    "start": "10:00",
    "end": "20:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 5,
    "start": "20:00",
    "end": "23:59",
    "capacity": 3
   },
   {
    "dayOfWeek": 6,
    "start": "00:00",
    "end": "08:00",
    "capacity": 2
   },
   {
    "dayOfWeek": 6,
    "start": "08:00",
    "end": "10:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 6,
    "start": "10:00",
    "end": "20:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 6,
    "start": "20:00",
    "end": "23:59",
    "capacity": 3
   },
   {
    "dayOfWeek": 7,
    "start": "00:00",
    "end": "08:00",
    "capacity": 2
   },
   {
    "dayOfWeek": 7,
    "start": "08:00",
    "end": "10:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 7,
    "start": "10:00",
    "end": "20:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 7,
    "start": "20:00",
    "end": "23:59",
    "capacity": 3
   }
  ]
 },
 {
  "id": "ae-staff-nurse",
  "kind": "staff",
  "name": "A&E nurses by shift (assumed)",
  "description": "Nurses on duty for each hour of the week, as used in the QEUH A&E model.",
  "source": "Assumed for the QEUH A&E model; not published data.",
  "assumptions": "Every number and shift time is an assumption to check with the department.",
  "defaultCapacity": 12,
  "periods": [
   {
    "dayOfWeek": 1,
    "start": "00:00",
    "end": "08:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 1,
    "start": "08:00",
    "end": "20:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 1,
    "start": "20:00",
    "end": "23:59",
    "capacity": 12
   },
   {
    "dayOfWeek": 2,
    "start": "00:00",
    "end": "08:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 2,
    "start": "08:00",
    "end": "20:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 2,
    "start": "20:00",
    "end": "23:59",
    "capacity": 12
   },
   {
    "dayOfWeek": 3,
    "start": "00:00",
    "end": "08:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 3,
    "start": "08:00",
    "end": "20:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 3,
    "start": "20:00",
    "end": "23:59",
    "capacity": 12
   },
   {
    "dayOfWeek": 4,
    "start": "00:00",
    "end": "08:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 4,
    "start": "08:00",
    "end": "20:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 4,
    "start": "20:00",
    "end": "23:59",
    "capacity": 12
   },
   {
    "dayOfWeek": 5,
    "start": "00:00",
    "end": "08:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 5,
    "start": "08:00",
    "end": "20:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 5,
    "start": "20:00",
    "end": "23:59",
    "capacity": 12
   },
   {
    "dayOfWeek": 6,
    "start": "00:00",
    "end": "08:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 6,
    "start": "08:00",
    "end": "20:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 6,
    "start": "20:00",
    "end": "23:59",
    "capacity": 12
   },
   {
    "dayOfWeek": 7,
    "start": "00:00",
    "end": "08:00",
    "capacity": 12
   },
   {
    "dayOfWeek": 7,
    "start": "08:00",
    "end": "20:00",
    "capacity": 14
   },
   {
    "dayOfWeek": 7,
    "start": "20:00",
    "end": "23:59",
    "capacity": 12
   }
  ]
 },
 {
  "id": "ae-staff-doctor",
  "kind": "staff",
  "name": "A&E doctors by shift (assumed)",
  "description": "Doctors on duty for each hour of the week, as used in the QEUH A&E model.",
  "source": "Assumed for the QEUH A&E model; not published data.",
  "assumptions": "Every number and shift time is an assumption to check with the department.",
  "defaultCapacity": 9,
  "periods": [
   {
    "dayOfWeek": 1,
    "start": "00:00",
    "end": "08:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 1,
    "start": "08:00",
    "end": "10:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 1,
    "start": "10:00",
    "end": "14:00",
    "capacity": 11
   },
   {
    "dayOfWeek": 1,
    "start": "14:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 1,
    "start": "22:00",
    "end": "23:59",
    "capacity": 9
   },
   {
    "dayOfWeek": 2,
    "start": "00:00",
    "end": "08:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 2,
    "start": "08:00",
    "end": "10:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 2,
    "start": "10:00",
    "end": "14:00",
    "capacity": 11
   },
   {
    "dayOfWeek": 2,
    "start": "14:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 2,
    "start": "22:00",
    "end": "23:59",
    "capacity": 9
   },
   {
    "dayOfWeek": 3,
    "start": "00:00",
    "end": "08:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 3,
    "start": "08:00",
    "end": "10:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 3,
    "start": "10:00",
    "end": "14:00",
    "capacity": 11
   },
   {
    "dayOfWeek": 3,
    "start": "14:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 3,
    "start": "22:00",
    "end": "23:59",
    "capacity": 9
   },
   {
    "dayOfWeek": 4,
    "start": "00:00",
    "end": "08:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 4,
    "start": "08:00",
    "end": "10:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 4,
    "start": "10:00",
    "end": "14:00",
    "capacity": 11
   },
   {
    "dayOfWeek": 4,
    "start": "14:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 4,
    "start": "22:00",
    "end": "23:59",
    "capacity": 9
   },
   {
    "dayOfWeek": 5,
    "start": "00:00",
    "end": "08:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 5,
    "start": "08:00",
    "end": "10:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 5,
    "start": "10:00",
    "end": "14:00",
    "capacity": 11
   },
   {
    "dayOfWeek": 5,
    "start": "14:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 5,
    "start": "22:00",
    "end": "23:59",
    "capacity": 9
   },
   {
    "dayOfWeek": 6,
    "start": "00:00",
    "end": "08:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 6,
    "start": "08:00",
    "end": "10:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 6,
    "start": "10:00",
    "end": "14:00",
    "capacity": 10
   },
   {
    "dayOfWeek": 6,
    "start": "14:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 6,
    "start": "22:00",
    "end": "23:59",
    "capacity": 9
   },
   {
    "dayOfWeek": 7,
    "start": "00:00",
    "end": "08:00",
    "capacity": 6
   },
   {
    "dayOfWeek": 7,
    "start": "08:00",
    "end": "10:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 7,
    "start": "10:00",
    "end": "14:00",
    "capacity": 10
   },
   {
    "dayOfWeek": 7,
    "start": "14:00",
    "end": "22:00",
    "capacity": 13
   },
   {
    "dayOfWeek": 7,
    "start": "22:00",
    "end": "23:59",
    "capacity": 9
   }
  ]
 },
 {
  "id": "ae-staff-xraymachine",
  "kind": "staff",
  "name": "A&E x-ray machine by shift (assumed)",
  "description": "X-ray machine on duty for each hour of the week, as used in the QEUH A&E model.",
  "source": "Assumed for the QEUH A&E model; not published data.",
  "assumptions": "Every number and shift time is an assumption to check with the department.",
  "defaultCapacity": 2,
  "periods": [
   {
    "dayOfWeek": 1,
    "start": "00:00",
    "end": "08:00",
    "capacity": 1
   },
   {
    "dayOfWeek": 1,
    "start": "08:00",
    "end": "20:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 1,
    "start": "20:00",
    "end": "23:59",
    "capacity": 2
   },
   {
    "dayOfWeek": 2,
    "start": "00:00",
    "end": "08:00",
    "capacity": 1
   },
   {
    "dayOfWeek": 2,
    "start": "08:00",
    "end": "20:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 2,
    "start": "20:00",
    "end": "23:59",
    "capacity": 2
   },
   {
    "dayOfWeek": 3,
    "start": "00:00",
    "end": "08:00",
    "capacity": 1
   },
   {
    "dayOfWeek": 3,
    "start": "08:00",
    "end": "20:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 3,
    "start": "20:00",
    "end": "23:59",
    "capacity": 2
   },
   {
    "dayOfWeek": 4,
    "start": "00:00",
    "end": "08:00",
    "capacity": 1
   },
   {
    "dayOfWeek": 4,
    "start": "08:00",
    "end": "20:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 4,
    "start": "20:00",
    "end": "23:59",
    "capacity": 2
   },
   {
    "dayOfWeek": 5,
    "start": "00:00",
    "end": "08:00",
    "capacity": 1
   },
   {
    "dayOfWeek": 5,
    "start": "08:00",
    "end": "20:00",
    "capacity": 3
   },
   {
    "dayOfWeek": 5,
    "start": "20:00",
    "end": "23:59",
    "capacity": 2
   },
   {
    "dayOfWeek": 6,
    "start": "00:00",
    "end": "08:00",
    "capacity": 1
   },
   {
    "dayOfWeek": 6,
    "start": "08:00",
    "end": "23:59",
    "capacity": 2
   },
   {
    "dayOfWeek": 7,
    "start": "00:00",
    "end": "08:00",
    "capacity": 1
   },
   {
    "dayOfWeek": 7,
    "start": "08:00",
    "end": "23:59",
    "capacity": 2
   }
  ]
 },
 {
  "id": "ae-staff-bloodslab",
  "kind": "staff",
  "name": "A&E bloods lab by shift (assumed)",
  "description": "Bloods lab on duty for each hour of the week, as used in the QEUH A&E model.",
  "source": "Assumed for the QEUH A&E model; not published data.",
  "assumptions": "Every number and shift time is an assumption to check with the department.",
  "defaultCapacity": 6,
  "periods": [
   {
    "dayOfWeek": 1,
    "start": "00:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 1,
    "start": "08:00",
    "end": "20:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 1,
    "start": "20:00",
    "end": "23:59",
    "capacity": 6
   },
   {
    "dayOfWeek": 2,
    "start": "00:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 2,
    "start": "08:00",
    "end": "20:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 2,
    "start": "20:00",
    "end": "23:59",
    "capacity": 6
   },
   {
    "dayOfWeek": 3,
    "start": "00:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 3,
    "start": "08:00",
    "end": "20:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 3,
    "start": "20:00",
    "end": "23:59",
    "capacity": 6
   },
   {
    "dayOfWeek": 4,
    "start": "00:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 4,
    "start": "08:00",
    "end": "20:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 4,
    "start": "20:00",
    "end": "23:59",
    "capacity": 6
   },
   {
    "dayOfWeek": 5,
    "start": "00:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 5,
    "start": "08:00",
    "end": "20:00",
    "capacity": 8
   },
   {
    "dayOfWeek": 5,
    "start": "20:00",
    "end": "23:59",
    "capacity": 6
   },
   {
    "dayOfWeek": 6,
    "start": "00:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 6,
    "start": "08:00",
    "end": "20:00",
    "capacity": 7
   },
   {
    "dayOfWeek": 6,
    "start": "20:00",
    "end": "23:59",
    "capacity": 6
   },
   {
    "dayOfWeek": 7,
    "start": "00:00",
    "end": "08:00",
    "capacity": 4
   },
   {
    "dayOfWeek": 7,
    "start": "08:00",
    "end": "20:00",
    "capacity": 7
   },
   {
    "dayOfWeek": 7,
    "start": "20:00",
    "end": "23:59",
    "capacity": 6
   }
  ]
 }
]);
