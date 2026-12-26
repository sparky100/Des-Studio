// Ready-made sections: the QEUH Glasgow A&E model, one entry per section (reusable components, step 4).
// Generated from the revised A&E model with extractSectionComponent, then given a source and the
// assumptions behind it. Adding one is a copy and goes through the same review as a saved file.
// Staffing, treatment times and the triage mix are assumptions, not validated data.
export const SECTION_LIBRARY = Object.freeze([
 {
  "id": "ae-qeuh-front-door",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "Front Door / Triage",
   "description": "Arrivals and nurse triage",
   "color": "#4A90D9",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_triage",
      "name": "Triage Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_triage_nurse",
      "name": "TriageNurse",
      "role": "server",
      "count": 2,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     }
    ],
    "bEvents": [
     {
      "id": "b_arrive",
      "name": "Patient Arrives",
      "scheduledTime": "0",
      "effect": [
       "ARRIVE(Patient, Triage Queue)"
      ],
      "schedules": [
       {
        "eventId": "b_arrive",
        "dist": "SchedulePattern",
        "distParams": {
         "schedulePattern": {
          "type": "weekly",
          "mode": "absolute",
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
         }
        }
       }
      ],
      "description": "One arrival stream for all patients. Rate per hour comes from the published weekly attendance grid."
     },
     {
      "id": "b_triage_done",
      "name": "Triage Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE(TriageNurse)"
      ],
      "schedules": [],
      "description": "Sends each patient to the area that matches their triage category.",
      "routing": [
       {
        "condition": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 1
        },
        "queueName": "Resus Queue"
       },
       {
        "condition": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 2
        },
        "queueName": "High Dependency Queue"
       },
       {
        "condition": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 3
        },
        "queueName": "Majors Queue"
       }
      ],
      "defaultQueueName": "Minors Queue"
     }
    ],
    "cEvents": [
     {
      "id": "c_triage",
      "name": "Start Triage",
      "priority": 1,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Triage Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(TriageNurse).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "ASSIGN(Triage Queue, TriageNurse)"
      ],
      "cSchedules": [
       {
        "eventId": "b_triage_done",
        "dist": "Triangular",
        "distParams": {
         "min": "1",
         "mode": "2",
         "max": "4"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 1
        }
       },
       {
        "eventId": "b_triage_done",
        "dist": "Triangular",
        "distParams": {
         "min": "4",
         "mode": "7",
         "max": "12"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Most urgent patients are triaged first; immediate patients get a very short triage."
     }
    ]
   },
   "links": [
    {
     "kind": "queue",
     "name": "Resus Queue",
     "definition": {
      "id": "q_resus",
      "name": "Resus Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "queue",
     "name": "High Dependency Queue",
     "definition": {
      "id": "q_hd",
      "name": "High Dependency Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "queue",
     "name": "Majors Queue",
     "definition": {
      "id": "q_majors",
      "name": "Majors Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "queue",
     "name": "Minors Queue",
     "definition": {
      "id": "q_minors",
      "name": "Minors Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity"
     ]
    }
   ],
   "feeds": [],
   "skills": [],
   "source": "Arrivals by hour and weekday from Public Health Scotland, Monthly A&E Activity and Waiting Times, \"When\" file, site G405H (104,192 attendances, Nov 2025 to Oct 2026), rounded to whole patients an hour.",
   "assumptions": "Triage mix (5, 20, 40, 30 and 5% for categories 1 to 5), triage nurse numbers and shift times, and triage times. The model needs a real-world start date for the weekly arrivals. The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 },
 {
  "id": "ae-qeuh-resus",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "Resuscitation",
   "description": "Resuscitation spaces",
   "color": "#27AE60",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_resus",
      "name": "Resus Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_resus",
      "name": "ResusBay",
      "role": "server",
      "count": 7,
      "attrDefs": []
     }
    ],
    "bEvents": [
     {
      "id": "b_resus_in",
      "name": "Resus Nursing Assessment Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE_COSEIZED([Nurse], Doctor Assessment Queue)"
      ],
      "schedules": [],
      "description": "The nurse is freed. The patient keeps the space."
     }
    ],
    "cEvents": [
     {
      "id": "c_resus_in",
      "name": "Take Into Resus",
      "priority": 0,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Resus Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(ResusBay).count",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(Nurse).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "COSEIZE(Resus Queue, ResusBay, Nurse)"
      ],
      "cSchedules": [
       {
        "eventId": "b_resus_in",
        "dist": "Triangular",
        "distParams": {
         "min": "10",
         "mode": "15",
         "max": "30"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Patient takes a resus space, which they keep until they leave, and a nurse settles them."
     }
    ]
   },
   "links": [
    {
     "kind": "queue",
     "name": "Doctor Assessment Queue",
     "definition": {
      "id": "q_assess",
      "name": "Doctor Assessment Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity"
     ]
    },
    {
     "kind": "entityType",
     "name": "Nurse",
     "definition": {
      "id": "et_nurse",
      "name": "Nurse",
      "role": "server",
      "count": 12,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     },
     "attrsUsed": []
    }
   ],
   "feeds": [
    {
     "queue": "Resus Queue",
     "from": [
      "Triage Complete"
     ]
    }
   ],
   "skills": [],
   "source": "Seven resuscitation spaces: Healthcare Improvement Scotland review of NHS Greater Glasgow and Clyde emergency departments, March 2025, page 50.",
   "assumptions": "Nurse assessment and treatment times. The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 },
 {
  "id": "ae-qeuh-hd",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "High Dependency",
   "description": "High Dependency spaces",
   "color": "#C0392B",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_hd",
      "name": "High Dependency Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_hd",
      "name": "HighDependencySpace",
      "role": "server",
      "count": 16,
      "attrDefs": []
     }
    ],
    "bEvents": [
     {
      "id": "b_hd_in",
      "name": "High Dependency Nursing Assessment Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE_COSEIZED([Nurse], Doctor Assessment Queue)"
      ],
      "schedules": [],
      "description": "The nurse is freed. The patient keeps the space."
     }
    ],
    "cEvents": [
     {
      "id": "c_hd_in",
      "name": "Take Into High Dependency",
      "priority": 1,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(High Dependency Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(HighDependencySpace).count",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(Nurse).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "COSEIZE(High Dependency Queue, HighDependencySpace, Nurse)"
      ],
      "cSchedules": [
       {
        "eventId": "b_hd_in",
        "dist": "Triangular",
        "distParams": {
         "min": "10",
         "mode": "15",
         "max": "25"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Patient takes a high dependency space, which they keep until they leave, and a nurse settles them."
     }
    ]
   },
   "links": [
    {
     "kind": "queue",
     "name": "Doctor Assessment Queue",
     "definition": {
      "id": "q_assess",
      "name": "Doctor Assessment Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity"
     ]
    },
    {
     "kind": "entityType",
     "name": "Nurse",
     "definition": {
      "id": "et_nurse",
      "name": "Nurse",
      "role": "server",
      "count": 12,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     },
     "attrsUsed": []
    }
   ],
   "feeds": [
    {
     "queue": "High Dependency Queue",
     "from": [
      "Triage Complete"
     ]
    }
   ],
   "skills": [],
   "source": "Sixteen high dependency spaces: Healthcare Improvement Scotland review, March 2025, page 50.",
   "assumptions": "Nurse assessment and treatment times. The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 },
 {
  "id": "ae-qeuh-majors",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "Majors",
   "description": "Majors spaces",
   "color": "#E67E22",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_majors",
      "name": "Majors Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_majors",
      "name": "MajorsSpace",
      "role": "server",
      "count": 25,
      "attrDefs": []
     }
    ],
    "bEvents": [
     {
      "id": "b_majors_in",
      "name": "Majors Nursing Assessment Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE_COSEIZED([Nurse], Doctor Assessment Queue)"
      ],
      "schedules": [],
      "description": "The nurse is freed. The patient keeps the space."
     }
    ],
    "cEvents": [
     {
      "id": "c_majors_in",
      "name": "Take Into Majors",
      "priority": 2,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Majors Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(MajorsSpace).count",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(Nurse).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "COSEIZE(Majors Queue, MajorsSpace, Nurse)"
      ],
      "cSchedules": [
       {
        "eventId": "b_majors_in",
        "dist": "Triangular",
        "distParams": {
         "min": "8",
         "mode": "12",
         "max": "20"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Patient takes a majors space, which they keep until they leave, and a nurse settles them."
     }
    ]
   },
   "links": [
    {
     "kind": "queue",
     "name": "Doctor Assessment Queue",
     "definition": {
      "id": "q_assess",
      "name": "Doctor Assessment Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity"
     ]
    },
    {
     "kind": "entityType",
     "name": "Nurse",
     "definition": {
      "id": "et_nurse",
      "name": "Nurse",
      "role": "server",
      "count": 12,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     },
     "attrsUsed": []
    }
   ],
   "feeds": [
    {
     "queue": "Majors Queue",
     "from": [
      "Triage Complete"
     ]
    }
   ],
   "skills": [],
   "source": "Twenty-five majors spaces: Healthcare Improvement Scotland review, March 2025, page 50.",
   "assumptions": "Nurse assessment and treatment times. The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 },
 {
  "id": "ae-qeuh-minors",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "Minors",
   "description": "Minors spaces",
   "color": "#8E44AD",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_minors",
      "name": "Minors Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_minors",
      "name": "MinorsSpace",
      "role": "server",
      "count": 10,
      "attrDefs": []
     }
    ],
    "bEvents": [
     {
      "id": "b_minors_in",
      "name": "Minors Nursing Assessment Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE_COSEIZED([Nurse], Doctor Assessment Queue)"
      ],
      "schedules": [],
      "description": "The nurse is freed. The patient keeps the space."
     }
    ],
    "cEvents": [
     {
      "id": "c_minors_in",
      "name": "Take Into Minors",
      "priority": 3,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Minors Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(MinorsSpace).count",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(Nurse).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "COSEIZE(Minors Queue, MinorsSpace, Nurse)"
      ],
      "cSchedules": [
       {
        "eventId": "b_minors_in",
        "dist": "Triangular",
        "distParams": {
         "min": "3",
         "mode": "5",
         "max": "10"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Patient takes a minors space, which they keep until they leave, and a nurse settles them."
     }
    ]
   },
   "links": [
    {
     "kind": "queue",
     "name": "Doctor Assessment Queue",
     "definition": {
      "id": "q_assess",
      "name": "Doctor Assessment Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity"
     ]
    },
    {
     "kind": "entityType",
     "name": "Nurse",
     "definition": {
      "id": "et_nurse",
      "name": "Nurse",
      "role": "server",
      "count": 12,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     },
     "attrsUsed": []
    }
   ],
   "feeds": [
    {
     "queue": "Minors Queue",
     "from": [
      "Triage Complete"
     ]
    }
   ],
   "skills": [],
   "source": "Five minor injuries cubicles: Healthcare Improvement Scotland review, March 2025, page 50.",
   "assumptions": "Ten spaces in all (the 5 cubicles plus 5 seats in the waiting area), and treatment times. The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 },
 {
  "id": "ae-qeuh-doctor",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "Doctor Assessment and Decision",
   "description": "One shared doctor pool",
   "color": "#91a216",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_assess",
      "name": "Doctor Assessment Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     },
     {
      "id": "q_decision",
      "name": "Doctor Decision Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_nurse",
      "name": "Nurse",
      "role": "server",
      "count": 12,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     },
     {
      "id": "et_doctor",
      "name": "Doctor",
      "role": "server",
      "count": 6,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     }
    ],
    "bEvents": [
     {
      "id": "b_assess_done",
      "name": "Doctor Assessment Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE(Doctor)"
      ],
      "schedules": [],
      "description": "85% of resus, high dependency and majors patients have bloods. 45% of all patients have an X-ray.",
      "routing": [
       {
        "condition": {
         "operator": "AND",
         "clauses": [
          {
           "variable": "Entity.acuity",
           "operator": "<=",
           "value": 3
          },
          {
           "variable": "Entity.bloodsDraw",
           "operator": "<",
           "value": 0.85
          }
         ]
        },
        "queueName": "Lab Queue"
       },
       {
        "condition": {
         "variable": "Entity.xrayDraw",
         "operator": "<",
         "value": 0.45
        },
        "queueName": "Xray Queue"
       }
      ],
      "defaultQueueName": "Doctor Decision Queue"
     },
     {
      "id": "b_decide_done",
      "name": "Doctor Decision Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE(Doctor)"
      ],
      "schedules": [],
      "description": "Admission chance by triage category: 80%, 60%, 32%, then 5% for standard and non-urgent.",
      "routing": [
       {
        "condition": {
         "operator": "AND",
         "clauses": [
          {
           "variable": "Entity.acuity",
           "operator": "==",
           "value": 1
          },
          {
           "variable": "Entity.admitDraw",
           "operator": "<",
           "value": 0.8
          }
         ]
        },
        "queueName": "Boarding Queue"
       },
       {
        "condition": {
         "operator": "AND",
         "clauses": [
          {
           "variable": "Entity.acuity",
           "operator": "==",
           "value": 2
          },
          {
           "variable": "Entity.admitDraw",
           "operator": "<",
           "value": 0.6
          }
         ]
        },
        "queueName": "Boarding Queue"
       },
       {
        "condition": {
         "operator": "AND",
         "clauses": [
          {
           "variable": "Entity.acuity",
           "operator": "==",
           "value": 3
          },
          {
           "variable": "Entity.admitDraw",
           "operator": "<",
           "value": 0.32
          }
         ]
        },
        "queueName": "Boarding Queue"
       },
       {
        "condition": {
         "operator": "AND",
         "clauses": [
          {
           "variable": "Entity.acuity",
           "operator": ">=",
           "value": 4
          },
          {
           "variable": "Entity.admitDraw",
           "operator": "<",
           "value": 0.05
          }
         ]
        },
        "queueName": "Boarding Queue"
       }
      ],
      "defaultQueueName": "Treatment And Discharge Queue"
     }
    ],
    "cEvents": [
     {
      "id": "c_assess",
      "name": "Start Doctor Assessment",
      "priority": 2,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Doctor Assessment Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(Doctor).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "ASSIGN(Doctor Assessment Queue, Doctor)"
      ],
      "cSchedules": [
       {
        "eventId": "b_assess_done",
        "dist": "Triangular",
        "distParams": {
         "min": "30",
         "mode": "45",
         "max": "90"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 1
        }
       },
       {
        "eventId": "b_assess_done",
        "dist": "Triangular",
        "distParams": {
         "min": "20",
         "mode": "35",
         "max": "60"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 2
        }
       },
       {
        "eventId": "b_assess_done",
        "dist": "Triangular",
        "distParams": {
         "min": "15",
         "mode": "25",
         "max": "50"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 3
        }
       },
       {
        "eventId": "b_assess_done",
        "dist": "Triangular",
        "distParams": {
         "min": "8",
         "mode": "14",
         "max": "25"
        },
        "useEntityCtx": true
       }
      ],
      "description": "First doctor assessment. One queue for all doctors, most urgent first."
     },
     {
      "id": "c_decide",
      "name": "Start Doctor Decision",
      "priority": 1,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Doctor Decision Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(Doctor).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "ASSIGN(Doctor Decision Queue, Doctor)"
      ],
      "cSchedules": [
       {
        "eventId": "b_decide_done",
        "dist": "Triangular",
        "distParams": {
         "min": "15",
         "mode": "25",
         "max": "45"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 1
        }
       },
       {
        "eventId": "b_decide_done",
        "dist": "Triangular",
        "distParams": {
         "min": "10",
         "mode": "18",
         "max": "35"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 2
        }
       },
       {
        "eventId": "b_decide_done",
        "dist": "Triangular",
        "distParams": {
         "min": "8",
         "mode": "14",
         "max": "25"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "==",
         "value": 3
        }
       },
       {
        "eventId": "b_decide_done",
        "dist": "Triangular",
        "distParams": {
         "min": "4",
         "mode": "7",
         "max": "12"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Doctor reviews results and decides whether to admit. Taken ahead of new assessments so spaces are freed."
     }
    ]
   },
   "links": [
    {
     "kind": "queue",
     "name": "Lab Queue",
     "definition": {
      "id": "q_lab",
      "name": "Lab Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "queue",
     "name": "Xray Queue",
     "definition": {
      "id": "q_xray",
      "name": "Xray Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "queue",
     "name": "Boarding Queue",
     "definition": {
      "id": "q_board",
      "name": "Boarding Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "queue",
     "name": "Treatment And Discharge Queue",
     "definition": {
      "id": "q_leave",
      "name": "Treatment And Discharge Queue",
      "discipline": "FIFO",
      "customerType": "Patient"
     }
    },
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity",
      "bloodsDraw",
      "xrayDraw",
      "admitDraw"
     ]
    }
   ],
   "feeds": [
    {
     "queue": "Doctor Assessment Queue",
     "from": [
      "Resus Nursing Assessment Complete",
      "High Dependency Nursing Assessment Complete",
      "Majors Nursing Assessment Complete",
      "Minors Nursing Assessment Complete"
     ]
    },
    {
     "queue": "Doctor Decision Queue",
     "from": [
      "Bloods Complete",
      "X-ray Complete"
     ]
    }
   ],
   "skills": [],
   "source": "None published.",
   "assumptions": "Doctor numbers and shift times (6 overnight, 8 from 08:00, 11 from 10:00, 10 at weekends, 13 from 14:00, 9 from 22:00), and assessment and decision times. The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 },
 {
  "id": "ae-qeuh-diag",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "Diagnostics (X-ray & Bloods)",
   "description": "Bloods and X-ray",
   "color": "#E74C3C",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_lab",
      "name": "Lab Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     },
     {
      "id": "q_xray",
      "name": "Xray Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_xray",
      "name": "XrayMachine",
      "role": "server",
      "count": 1,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      "shiftBehavior": "delay"
     },
     {
      "id": "et_lab",
      "name": "BloodsLab",
      "role": "server",
      "count": 4,
      "attrDefs": [],
      "schedulePattern": {
       "type": "weekly",
       "mode": "absolute",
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
      },
      "shiftBehavior": "delay"
     }
    ],
    "bEvents": [
     {
      "id": "b_lab_done",
      "name": "Bloods Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE(BloodsLab)"
      ],
      "schedules": [],
      "description": "On to X-ray if one is needed, otherwise back to the doctor.",
      "routing": [
       {
        "condition": {
         "variable": "Entity.xrayDraw",
         "operator": "<",
         "value": 0.45
        },
        "queueName": "Xray Queue"
       }
      ],
      "defaultQueueName": "Doctor Decision Queue"
     },
     {
      "id": "b_xray_done",
      "name": "X-ray Complete",
      "scheduledTime": "9999",
      "effect": [
       "RELEASE(XrayMachine, Doctor Decision Queue)"
      ],
      "schedules": [],
      "description": "Back to the doctor for a decision."
     }
    ],
    "cEvents": [
     {
      "id": "c_lab",
      "name": "Start Bloods",
      "priority": 3,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Lab Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(BloodsLab).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "ASSIGN(Lab Queue, BloodsLab)"
      ],
      "cSchedules": [
       {
        "eventId": "b_lab_done",
        "dist": "Triangular",
        "distParams": {
         "min": "20",
         "mode": "45",
         "max": "75"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Bloods taken, processed and reported."
     },
     {
      "id": "c_xray",
      "name": "Start X-ray",
      "priority": 3,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Xray Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(XrayMachine).count",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "ASSIGN(Xray Queue, XrayMachine)"
      ],
      "cSchedules": [
       {
        "eventId": "b_xray_done",
        "dist": "Triangular",
        "distParams": {
         "min": "5",
         "mode": "10",
         "max": "20"
        },
        "useEntityCtx": true
       }
      ],
      "description": "X-ray taken."
     }
    ]
   },
   "links": [
    {
     "kind": "queue",
     "name": "Doctor Decision Queue",
     "definition": {
      "id": "q_decision",
      "name": "Doctor Decision Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     }
    },
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity",
      "xrayDraw"
     ]
    }
   ],
   "feeds": [
    {
     "queue": "Lab Queue",
     "from": [
      "Doctor Assessment Complete"
     ]
    },
    {
     "queue": "Xray Queue",
     "from": [
      "Doctor Assessment Complete"
     ]
    }
   ],
   "skills": [],
   "source": "X-ray and bloods times are from the original benchmark A&E model.",
   "assumptions": "Staff numbers and shift times for the X-ray machine and the bloods lab. The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 },
 {
  "id": "ae-qeuh-out",
  "group": "A&E department, QEUH Glasgow",
  "component": {
   "format": "flow-section-component",
   "version": 1,
   "name": "Leaving (Ward or Home)",
   "description": "Waiting for a ward bed, or going home",
   "color": "#F39C12",
   "sourceModel": "Queen Elizabeth University Hospital A&E, Glasgow (revised model)",
   "elements": {
    "queues": [
     {
      "id": "q_board",
      "name": "Boarding Queue",
      "discipline": "PRIORITY(acuity)",
      "customerType": "Patient"
     },
     {
      "id": "q_leave",
      "name": "Treatment And Discharge Queue",
      "discipline": "FIFO",
      "customerType": "Patient"
     }
    ],
    "entityTypes": [
     {
      "id": "et_porter",
      "name": "Porter",
      "role": "server",
      "count": 6,
      "attrDefs": []
     }
    ],
    "bEvents": [
     {
      "id": "b_admitted",
      "name": "Admitted To Ward",
      "scheduledTime": "9999",
      "effect": [
       "COMPLETE()"
      ],
      "schedules": [],
      "description": "Patient leaves for the ward and their A&E space is freed."
     },
     {
      "id": "b_discharged",
      "name": "Discharged Home",
      "scheduledTime": "9999",
      "effect": [
       "COMPLETE()"
      ],
      "schedules": [],
      "description": "Patient goes home and their A&E space is freed."
     },
     {
      "id": "b_bed_freed",
      "name": "Ward Bed Freed",
      "scheduledTime": "30",
      "effect": [
       "FILL(WardBeds, 1)"
      ],
      "schedules": [
       {
        "eventId": "b_bed_freed",
        "dist": "Piecewise",
        "distParams": {
         "cycleLength": "1440",
         "periods": [
          {
           "startTime": "0",
           "dist": "Exponential",
           "distParams": {
            "mean": "31.58"
           }
          },
          {
           "startTime": "480",
           "dist": "Exponential",
           "distParams": {
            "mean": "31.58"
           }
          },
          {
           "startTime": "660",
           "dist": "Exponential",
           "distParams": {
            "mean": "26.09"
           }
          },
          {
           "startTime": "780",
           "dist": "Exponential",
           "distParams": {
            "mean": "10.17"
           }
          },
          {
           "startTime": "1080",
           "dist": "Exponential",
           "distParams": {
            "mean": "10.17"
           }
          },
          {
           "startTime": "1260",
           "dist": "Exponential",
           "distParams": {
            "mean": "22.22"
           }
          }
         ]
        }
       }
      ],
      "description": "A ward bed becomes available for an A&E patient. Most are freed in the afternoon."
     }
    ],
    "cEvents": [
     {
      "id": "c_board",
      "name": "Transfer To Ward",
      "priority": 0,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Boarding Queue).length",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "idle(Porter).count",
         "operator": ">",
         "value": 0
        },
        {
         "variable": "container(WardBeds).level",
         "operator": ">=",
         "value": 1
        }
       ]
      },
      "effect": [
       "ASSIGN(Boarding Queue, Porter, WardBeds:1)"
      ],
      "cSchedules": [
       {
        "eventId": "b_admitted",
        "dist": "Triangular",
        "distParams": {
         "min": "10",
         "mode": "20",
         "max": "40"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Needs a freed ward bed and a porter. Until then the patient keeps their A&E space."
     },
     {
      "id": "c_escalate",
      "name": "Move A Patient To The Ward Early",
      "priority": 0,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Boarding Queue).length",
         "operator": ">",
         "value": 17
        },
        {
         "variable": "container(WardBeds).level",
         "operator": "<",
         "value": 1
        }
       ]
      },
      "effect": [
       "FILL(WardBeds, 1)"
      ],
      "cSchedules": [],
      "description": "Escalation. When too many patients are waiting for a ward bed, wards take one ahead of a discharge."
     },
     {
      "id": "c_leave",
      "name": "Treat And Discharge",
      "priority": 0,
      "condition": {
       "operator": "AND",
       "clauses": [
        {
         "variable": "queue(Treatment And Discharge Queue).length",
         "operator": ">",
         "value": 0
        }
       ]
      },
      "effect": [
       "DELAY(Treatment And Discharge Queue)"
      ],
      "cSchedules": [
       {
        "eventId": "b_discharged",
        "dist": "Triangular",
        "distParams": {
         "min": "30",
         "mode": "75",
         "max": "180"
        },
        "useEntityCtx": true,
        "when": {
         "variable": "Entity.acuity",
         "operator": "<=",
         "value": 3
        }
       },
       {
        "eventId": "b_discharged",
        "dist": "Triangular",
        "distParams": {
         "min": "8",
         "mode": "15",
         "max": "30"
        },
        "useEntityCtx": true
       }
      ],
      "description": "Treatment, observation and leaving. Takes longer for sicker patients."
     }
    ]
   },
   "links": [
    {
     "kind": "entityType",
     "name": "Patient",
     "definition": {
      "id": "et_patient",
      "name": "Patient",
      "role": "customer",
      "count": 0,
      "attrDefs": [
       {
        "name": "acuity",
        "valueType": "number",
        "defaultValue": 3,
        "mutable": true,
        "dist": "Categorical",
        "distParams": {
         "options": [
          {
           "value": 1,
           "weight": 5
          },
          {
           "value": 2,
           "weight": 20
          },
          {
           "value": 3,
           "weight": 40
          },
          {
           "value": 4,
           "weight": 30
          },
          {
           "value": 5,
           "weight": 5
          }
         ]
        }
       },
       {
        "name": "bloodsDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "xrayDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       },
       {
        "name": "admitDraw",
        "valueType": "number",
        "defaultValue": 0,
        "mutable": true,
        "dist": "Uniform",
        "distParams": {
         "min": "0",
         "max": "1"
        }
       }
      ]
     },
     "attrsUsed": [
      "acuity"
     ]
    },
    {
     "kind": "containerType",
     "name": "WardBeds",
     "definition": {
      "id": "WardBeds",
      "name": "WardBeds",
      "capacity": 12,
      "initialLevel": 4
     }
    }
   ],
   "feeds": [
    {
     "queue": "Boarding Queue",
     "from": [
      "Doctor Decision Complete"
     ]
    },
    {
     "queue": "Treatment And Discharge Queue",
     "from": [
      "Doctor Decision Complete"
     ]
    }
   ],
   "skills": [],
   "source": "About 30% of attendances are admitted: Public Health Scotland, same dataset, \"Discharge\" file.",
   "assumptions": "Chance of admission by triage category (80, 60, 32 and 5%), about 81 ward beds freed a day (mostly 13:00 to 21:00), and the point at which wards take a patient early (more than 17 waiting). The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated."
  }
 }
]);
