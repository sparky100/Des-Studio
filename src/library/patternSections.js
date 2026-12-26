// Modelling patterns as ready-made sections.
//
// These are the nine patterns offered by "Add pattern" in Draw. Each one is an ordinary
// section component (src/model/sectionComponent.js), so it is added the same way as any
// other saved or ready-made section: copied in, renamed on a clash, never touching what the
// model already has, and grouped in its own named section.
//
// The numbers are teaching defaults, chosen so each pattern runs stably and shows its effect
// straight away. The queueing result each one should reproduce is written in `assumptions`
// and checked by tests/library/patternSections.test.js.

const exp = (mean) => ({ dist: "Exponential", distParams: { mean: String(mean) } });
const fixed = (value) => ({ dist: "Fixed", distParams: { value: String(value) } });

const CUSTOMER_LINK = Object.freeze({
  kind: "entityType",
  name: "Customer",
  definition: { id: "pat_customer", name: "Customer", role: "customer", attrDefs: [] },
  attrsUsed: [],
});

/** A server type the pattern owns, so adding a pattern never takes capacity from another part of the model. */
const server = (id, name, extra = {}) => ({ id, name, role: "server", count: 1, attrDefs: [], ...extra });
const queue = (id, name, extra = {}) => ({ id, name, customerType: "Customer", discipline: "FIFO", ...extra });
/** Repeats itself, first at time 0. */
const arrivals = (id, name, effect, delay, extraSchedules = []) => ({
  id, name, scheduledTime: "0", effect: [].concat(effect), schedules: [{ eventId: id, ...delay }, ...extraSchedules],
});
/** Only a schedule triggers it. */
const later = (id, name, effect) => ({ id, name, scheduledTime: "9999", effect: [].concat(effect), schedules: [] });
const when = (id, name, priority, condition, effect, completes, delay) => ({
  id, name, priority, condition, effect: [].concat(effect),
  cSchedules: completes ? [{ eventId: completes, ...delay, useEntityCtx: true }] : [],
});

const component = (name, description, color, elements, extra = {}) => ({
  format: "flow-section-component",
  version: 1,
  name,
  description,
  color,
  sourceModel: "Flow modelling patterns",
  elements: { queues: [], entityTypes: [], bEvents: [], cEvents: [], ...elements },
  links: [CUSTOMER_LINK],
  feeds: [],
  skills: [],
  source: "A standard queueing structure, with teaching numbers. Replace the numbers with your own.",
  ...extra,
});

const SINGLE = component(
  "Single queue service",
  "Customers arrive, wait in one line and are served by one server",
  "#4A90D9",
  {
    queues: [queue("pat_sq_queue", "Service Queue")],
    entityTypes: [server("pat_sq_server", "Server")],
    bEvents: [
      arrivals("pat_sq_arrive", "Customer Arrival", "ARRIVE(Customer, Service Queue)", exp(5)),
      later("pat_sq_done", "Service Complete", "COMPLETE()"),
    ],
    cEvents: [when("pat_sq_serve", "Service", 1, "queue(Service Queue).length > 0 AND idle(Server).count > 0", "ASSIGN(Service Queue, Server)", "pat_sq_done", exp(4))],
  },
  { assumptions: "Arrivals every 5 minutes on average, service 4 minutes on average, one server (M/M/1). Expected: server busy 80% of the time, average wait in the line 16 minutes." },
);

const TWO_STAGE = component(
  "Two-stage process",
  "Work passes through two stages in turn, each with its own queue and server",
  "#7B61C9",
  {
    queues: [queue("pat_ts_q1", "Stage 1 Queue"), queue("pat_ts_q2", "Stage 2 Queue")],
    entityTypes: [server("pat_ts_s1", "Stage 1 Server"), server("pat_ts_s2", "Stage 2 Server")],
    bEvents: [
      arrivals("pat_ts_arrive", "Customer Arrival", "ARRIVE(Customer, Stage 1 Queue)", exp(5)),
      later("pat_ts_done1", "Stage 1 Complete", "RELEASE(Stage 1 Server, Stage 2 Queue)"),
      later("pat_ts_done2", "Stage 2 Complete", "COMPLETE()"),
    ],
    cEvents: [
      when("pat_ts_serve1", "Stage 1", 1, "queue(Stage 1 Queue).length > 0 AND idle(Stage 1 Server).count > 0", "ASSIGN(Stage 1 Queue, Stage 1 Server)", "pat_ts_done1", exp(3)),
      when("pat_ts_serve2", "Stage 2", 2, "queue(Stage 2 Queue).length > 0 AND idle(Stage 2 Server).count > 0", "ASSIGN(Stage 2 Queue, Stage 2 Server)", "pat_ts_done2", exp(3)),
    ],
  },
  { assumptions: "Arrivals every 5 minutes on average, each stage 3 minutes on average, one server per stage. Expected: each server busy 60% of the time, 4.5 minutes waiting at each stage, 15 minutes from arrival to leaving." },
);

const RENEGING = component(
  "Reneging / abandonment",
  "Customers who wait too long give up and leave",
  "#D9534F",
  {
    queues: [queue("pat_rn_queue", "Waiting Queue")],
    entityTypes: [server("pat_rn_server", "Server")],
    bEvents: [
      arrivals("pat_rn_arrive", "Customer Arrival", "ARRIVE(Customer, Waiting Queue)", exp(2.5),
        [{ eventId: "pat_rn_renege", ...exp(4), isRenege: true }]),
      later("pat_rn_done", "Service Complete", "COMPLETE()"),
      later("pat_rn_renege", "Abandonment Timer", "RENEGE(ctx)"),
    ],
    cEvents: [when("pat_rn_serve", "Service", 1, "queue(Waiting Queue).length > 0 AND idle(Server).count > 0", "ASSIGN(Waiting Queue, Server)", "pat_rn_done", exp(2))],
  },
  { assumptions: "Arrivals every 2.5 minutes on average, service 2 minutes on average, patience 4 minutes on average (exponential), one server. Expected, from the one-server birth-death result with abandonment: about 26% of customers leave without being served and the server is busy about 60% of the time." },
);

const FINITE = component(
  "Finite capacity queue",
  "The waiting area holds a fixed number; arrivals who find it full are turned away",
  "#E8913A",
  {
    queues: [queue("pat_fc_queue", "Waiting Area", { capacity: "5" })],
    entityTypes: [server("pat_fc_server", "Server")],
    bEvents: [
      arrivals("pat_fc_arrive", "Customer Arrival", "ARRIVE(Customer, Waiting Area)", exp(2.5)),
      later("pat_fc_done", "Service Complete", "COMPLETE()"),
    ],
    cEvents: [when("pat_fc_serve", "Service", 1, "queue(Waiting Area).length > 0 AND idle(Server).count > 0", "ASSIGN(Waiting Area, Server)", "pat_fc_done", exp(2))],
  },
  { assumptions: "Arrivals every 2.5 minutes on average, service 2 minutes on average, one server, room for 5 waiting. Expected: about 6.6% of arrivals turned away (M/M/1/6)." },
);

const PRIORITY = component(
  "Priority queue",
  "Urgent customers are served before routine ones, whoever arrived first",
  "#C94F7C",
  {
    queues: [queue("pat_pq_queue", "Priority Queue", { customerType: "Priority Customer", discipline: "PRIORITY" })],
    entityTypes: [
      {
        id: "pat_pq_customer", name: "Priority Customer", role: "customer",
        attrDefs: [{
          name: "priority", valueType: "number", defaultValue: 2, mutable: true,
          dist: "Categorical", distParams: { options: [{ value: 1, weight: 20 }, { value: 2, weight: 80 }] },
        }],
      },
      server("pat_pq_server", "Server"),
    ],
    bEvents: [
      arrivals("pat_pq_arrive", "Customer Arrival", "ARRIVE(Priority Customer, Priority Queue)", exp(5)),
      later("pat_pq_done", "Service Complete", "COMPLETE()"),
    ],
    cEvents: [when("pat_pq_serve", "Priority Service", 1, "queue(Priority Queue).length > 0 AND idle(Server).count > 0", "ASSIGN(Priority Queue, Server)", "pat_pq_done", exp(4))],
  },
  {
    links: [],
    assumptions: "Priority 1 (urgent) for 20% of customers, priority 2 (routine) for 80%; lower number is served first. Arrivals every 5 minutes, service 4 minutes, one server. Expected waits: urgent 3.8 minutes, routine 19 minutes.",
  },
);

const BATCHING = component(
  "Batching",
  "Items wait until a group of five is ready, then are processed together",
  "#2E9E8F",
  {
    queues: [queue("pat_bt_queue", "Batch Queue")],
    entityTypes: [server("pat_bt_machine", "Machine")],
    bEvents: [
      arrivals("pat_bt_arrive", "Item Arrival", ["ARRIVE(Customer, Batch Queue)", "SET(itemsWaiting, itemsWaiting + 1)"], exp(2)),
      later("pat_bt_done", "Batch Complete", "COMPLETE()"),
    ],
    cEvents: [
      when("pat_bt_form", "Form Batch", 1, "itemsWaiting >= 5", ["BATCH(Batch Queue, 5)", "SET(itemsWaiting, itemsWaiting - 5)"]),
      when("pat_bt_serve", "Process Batch", 2, "queue(Batch Queue).length > itemsWaiting AND idle(Machine).count > 0", "ASSIGN(Batch Queue, Machine)", "pat_bt_done", fixed(6)),
    ],
  },
  {
    links: [CUSTOMER_LINK, { kind: "stateVariable", name: "itemsWaiting", definition: { id: "pat_bt_items", name: "itemsWaiting", initialValue: "0" } }],
    assumptions: "Items arrive every 2 minutes on average; five make a batch; a batch takes 6 minutes on the machine. Expected: machine busy 60% of the time, one batch completed per 10 minutes. The counter itemsWaiting is what keeps the machine from taking single items: it counts items not yet in a batch.",
  },
);

const FAILURE = component(
  "Server failure and repair",
  "A machine breaks down at random and is out of action while it is repaired",
  "#8A6D3B",
  {
    queues: [queue("pat_sf_queue", "Machine Queue")],
    entityTypes: [server("pat_sf_machine", "Machine", {
      mtbfDist: "Exponential", mtbfDistParams: { mean: "120" },
      mttrDist: "Exponential", mttrDistParams: { mean: "20" },
      failureScope: "unit",
    })],
    bEvents: [
      arrivals("pat_sf_arrive", "Job Arrival", "ARRIVE(Customer, Machine Queue)", exp(5)),
      later("pat_sf_done", "Job Complete", "COMPLETE()"),
    ],
    cEvents: [when("pat_sf_serve", "Machine Work", 1, "queue(Machine Queue).length > 0 AND idle(Machine).count > 0", "ASSIGN(Machine Queue, Machine)", "pat_sf_done", fixed(2))],
  },
  { assumptions: "Jobs every 5 minutes on average, 2 minutes each, one machine that runs 120 minutes on average between breakdowns and takes 20 to repair. Expected: machine available 85.7% of the time, and the queue stays stable because the machine is busy well under its available time." },
);

const COST = component(
  "Cost tracking",
  "Each completed service adds a cost, shown in the results",
  "#6C8E3A",
  {
    queues: [queue("pat_ct_queue", "Costed Queue")],
    entityTypes: [server("pat_ct_server", "Server")],
    bEvents: [
      arrivals("pat_ct_arrive", "Customer Arrival", "ARRIVE(Customer, Costed Queue)", exp(5)),
      later("pat_ct_done", "Service Complete", ["COMPLETE()", "COST(5)"]),
    ],
    cEvents: [when("pat_ct_serve", "Costed Service", 1, "queue(Costed Queue).length > 0 AND idle(Server).count > 0", "ASSIGN(Costed Queue, Server)", "pat_ct_done", exp(3))],
  },
  { assumptions: "A cost of 5 for every completed service (replace 5 with your own figure, a band rather than an exact price is fine). Arrivals every 5 minutes, service 3 minutes. Expected: total cost is 5 times the number served." },
);

const DELAY = component(
  "Delay (no resource)",
  "A timed hold with no server: recovery, cooling, paperwork",
  "#5B7DB1",
  {
    queues: [queue("pat_dl_queue", "Waiting Area")],
    bEvents: [
      arrivals("pat_dl_arrive", "Customer Arrival", "ARRIVE(Customer, Waiting Area)", exp(5)),
      later("pat_dl_done", "Delay Complete", "COMPLETE()"),
    ],
    cEvents: [when("pat_dl_hold", "Hold", 1, "queue(Waiting Area).length > 0", "DELAY(Waiting Area)", "pat_dl_done", fixed(5))],
  },
  { assumptions: "Arrivals every 5 minutes on average, each held for 5 minutes, nobody ever waits for a server. Expected: everyone spends exactly 5 minutes, and on average 1 customer is in the hold at a time." },
);

/** The pattern id used by "Add pattern" in Draw, mapped to its section component. */
export const PATTERN_COMPONENTS = Object.freeze({
  "single-queue": SINGLE,
  "two-stage": TWO_STAGE,
  "reneging": RENEGING,
  "finite-capacity": FINITE,
  "priority-queue": PRIORITY,
  "batching": BATCHING,
  "server-failure": FAILURE,
  "cost-tracking": COST,
  "delay-activity": DELAY,
});

/** The same components as ready-made sections, in the shape the Sections page lists them. */
export const PATTERN_SECTION_LIBRARY = Object.freeze(
  Object.entries(PATTERN_COMPONENTS).map(([id, c]) => ({ id: `pattern-${id}`, group: "Modelling patterns", component: c })),
);
