import { describe, expect, it } from "vitest";
import {
  applySuggestionPatch,
  applySchedulePatch,
  buildBatchAnalysisPrompt,
  buildCiResults,
  buildComparisonPrompt,
  buildExplainResultsPrompt,
  buildGoalGaps,
  buildNarrativePrompt,
  buildPlanRefinementPrompt,
  buildProposeNextStudyPrompt,
  buildProposeStudyPrompt,
  buildReportRecommendationsPrompt,
  buildResultsQueryPrompt,
  buildSensitivityPrompt,
  buildSuggestionPrompt,
  buildUtilisationMap,
  correctUtilisationFigures,
  evaluateSweepPointGoals,
  parsePlanRefinementResponse,
  parseSuggestionResponse,
  promptWordEstimate,
  buildKpis as buildKpisForContainers,
  CONTAINER_OVER_TIME_NOTE,
} from "../../src/llm/prompts.js";

const model = {
  name: "Clinic",
  description: "A small clinic with one nurse.",
  entityTypes: [{ id: "server-nurse", name: "Nurse", role: "server" }],
  queues: [{ id: "queue-main", name: "Main queue" }],
};

describe("LLM prompt builders", () => {
  it("builds a narrative prompt with structured JSON in the user message", () => {
    const prompt = buildNarrativePrompt(
      model,
      { warmupPeriod: 10, maxSimTime: 200, replications: 3, seed: 42 },
      {
        summary: { total: 20, served: 18, reneged: 2, avgWait: 9, avgSvc: 3, avgSojourn: 12 },
        waitDist: { "Main queue": { mean: 9, n: 18, p50: 8, p90: 14, p95: 16, p99: 18, values: [1, 9, 17] } },
      }
    );

    expect(prompt.kind).toBe("narrative");
    expect(prompt.messages[0].role).toBe("system");
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.model.name).toBe("Clinic");
    expect(payload.experiment).toEqual(expect.objectContaining({ warmup: 10, runDuration: 200, replications: 3, seed: 42 }));
    expect(payload.kpis.queues[0]).toEqual(expect.objectContaining({ name: "Main queue", meanWait: 9 }));
  });

  it("flags possible queue overload in the narrative instruction", () => {
    const prompt = buildNarrativePrompt(model, {}, { summary: { avgWait: 12, avgSvc: 4 } });
    expect(prompt.messages[1].content).toMatch(/2 x service time/i);
    expect(prompt.messages[1].content).toMatch(/possible overload/i);
  });

  it("keeps narrative prompts below the sprint token budget heuristic", () => {
    const prompt = buildNarrativePrompt(model, {}, { summary: { avgWait: 1, avgSvc: 1 } });
    expect(promptWordEstimate(prompt)).toBeLessThan(2000);
  });

  it("builds a comparison prompt containing both run labels", () => {
    const prompt = buildComparisonPrompt("Clinic", { label: "Option A", kpis: { served: 10 } }, { label: "Option B", kpis: { served: 12 } });
    const payload = JSON.parse(prompt.messages[1].content);

    expect(payload.runA.label).toBe("Option A");
    expect(payload.runB.label).toBe("Option B");
    expect(prompt.messages[0].content).toMatch(/Compare the two simulation runs/i);
  });

  it("builds sensitivity prompts from confidence interval stats", () => {
    const ciResults = buildCiResults({
      "summary.avgWait": { n: 5, mean: 8, lower: 6, upper: 10, stdDev: 2 },
    });
    const prompt = buildSensitivityPrompt("Clinic", { replications: 5 }, ciResults);
    const payload = JSON.parse(prompt.messages[1].content);

    expect(payload.confidenceIntervals[0]).toEqual(expect.objectContaining({
      name: "summary.avgWait",
      mean: 8,
      ci95Lower: 6,
      ci95Upper: 10,
      n: 5,
    }));
  });

  it("builds a merged explain-results prompt with narrative and JSON suggestions", () => {
    const ciResults = buildCiResults({
      "summary.avgWait": { n: 5, mean: 8, lower: 6, upper: 10, stdDev: 2 },
    });
    const prompt = buildExplainResultsPrompt(
      model,
      { warmupPeriod: 10, maxSimTime: 200, replications: 5, seed: 42 },
      {
        summary: { total: 20, served: 18, reneged: 2, avgWait: 9, avgSvc: 3, avgSojourn: 12 },
        waitDist: { "Main queue": { mean: 9, n: 18, p50: 8, p90: 14, p95: 16, p99: 18 } },
        aggregateStats: { "summary.avgWait": { n: 5, mean: 8, lower: 6, upper: 10 } },
      },
      ciResults
    );

    expect(prompt.kind).toBe("explainResults");
    expect(prompt.messages[0].role).toBe("system");
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.instruction).toMatch(/What Happened/i);
    expect(payload.instruction).toMatch(/What to Change/i);
    expect(payload.instruction).toMatch(/"suggestions"/i);
    expect(payload.instruction).toMatch(/json/i);
    expect(promptWordEstimate(prompt)).toBeLessThan(2000);
  });

  it("explain-results prompt includes sensitivity guidance when CI data is present", () => {
    const ciResults = buildCiResults({
      "summary.avgWait": { n: 10, mean: 8, lower: 6, upper: 10, stdDev: 2 },
    });
    const prompt = buildExplainResultsPrompt(model, { replications: 10 }, {}, ciResults);
    const instruction = prompt.messages[1].content;
    expect(instruction).toMatch(/confidence/i);
  });

  it("explain-results prompt notes low replication count when CI data is sparse", () => {
    const ciResults = buildCiResults({
      "summary.avgWait": { n: 2, mean: 8, lower: 6, upper: 10, stdDev: 2 },
    });
    const prompt = buildExplainResultsPrompt(model, { replications: 2 }, {}, ciResults);
    const instruction = prompt.messages[1].content;
    expect(instruction).toMatch(/uncertain|single/i);
  });

  it("builds a suggestion prompt with model structure and KPI data", () => {
    const prompt = buildSuggestionPrompt(
      model,
      { warmupPeriod: 10, maxSimTime: 200, replications: 3, seed: 42 },
      {
        summary: { total: 20, served: 18, reneged: 2, avgWait: 8.2, avgSvc: 4.1, avgSojourn: 12.3 },
        waitDist: { "Main queue": { mean: 8.2, n: 18, p50: 7, p90: 13, p95: 15, p99: 17, values: [2, 8, 15] } },
      }
    );
    expect(prompt.kind).toBe("suggestion");
    expect(prompt.messages[0].role).toBe("system");
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.model.entityTypes[0]).toEqual(expect.objectContaining({ name: "Nurse", role: "server" }));
    expect(payload.model.queues[0]).toEqual(expect.objectContaining({ name: "Main queue" }));
    expect(payload.kpis.queues[0].meanWait).toBe(8.2);
    expect(payload.kpis.avgWait).toBe(8.2);
    expect(payload.experiment.replications).toBe(3);
    // waitDist is omitted — percentile data is in kpis.queues and perQueue to avoid duplication
    expect(payload.waitDist).toBeUndefined();
    expect(payload.perQueue).toBeDefined();
  });

  it("includes per-resource utilisation and idleCount in suggestion prompt", () => {
    const modelWithServer = {
      ...model,
      entityTypes: [{ id: "server-nurse", name: "Nurse", role: "server", count: 2 }],
    };
    const prompt = buildSuggestionPrompt(
      modelWithServer,
      {},
      {
        summary: {
          total: 20, served: 18, reneged: 2, avgWait: 8.2, avgSvc: 4.1, avgSojourn: 12.3,
          perResource: { Nurse: { total: 2, busyCount: 2, idleCount: 0, utilisation: 1.0 } },
        },
      }
    );
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.kpis.resources[0]).toEqual(expect.objectContaining({
      name: "Nurse",
      utilisation: 100,
      busyCount: 2,
      idleCount: 0,
      totalServers: 2,
    }));
  });

  it("includes per-queue wait percentile and blocking/balking data in suggestion prompt", () => {
    const modelWithQueue = {
      ...model,
      queues: [{ id: "q1", name: "Main queue", discipline: "FIFO", capacity: 5 }],
    };
    const prompt = buildSuggestionPrompt(
      modelWithQueue,
      {},
      {
        summary: { total: 20, served: 18, reneged: 2, avgWait: 8.2, avgSvc: 4.1, avgSojourn: 12.3 },
        waitDist: { "Main queue": { n: 18, mean: 8.2, p50: 6.1, p90: 15.3, p95: 18.7, p99: 22.4 } },
        perQueue: { "Main queue": { blockingCount: 3, balkCount: 1 } },
      }
    );
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.kpis.queues[0]).toEqual(expect.objectContaining({
      name: "Main queue",
      meanWait: 8.2,
      p50: 6.1,
      p90: 15.3,
      p95: 18.7,
      p99: 22.4,
      blockingCount: 3,
      balkCount: 1,
    }));
    // waitDist removed — percentile data is already in kpis.queues; perQueue carries blocking/balking
    expect(payload.waitDist).toBeUndefined();
    expect(payload.perQueue["Main queue"]).toEqual({ blockingCount: 3, balkCount: 1 });
  });

  describe("buildResultsQueryPrompt", () => {
    const queryModel = {
      name: "Clinic",
      description: "A small clinic.",
      entityTypes: [{ name: "Nurse", role: "server" }, { name: "Patient", role: "customer" }],
      queues: [{ name: "Triage Queue", discipline: "FIFO", customerType: "Patient" }],
      stateVariables: [{ name: "shiftActive", initialValue: 1 }],
    };

    const queryResults = {
      summary: {
        total: 50,
        served: 45,
        reneged: 5,
        avgWait: 8.2,
        avgSvc: 4.1,
        avgSojourn: 12.3,
        warmupPeriod: 10,
        maxSimTime: 500,
        outcomes: {
          "route-exit:triage": { routeId: "route-exit:triage", routeLabel: "Exit", status: "completed", endedBy: "direct-routing", count: 12 },
        },
      },
    };

    it("builds a query prompt with kind 'query'", () => {
      const prompt = buildResultsQueryPrompt("Which queue had the longest wait?", queryModel, queryResults);
      expect(prompt.kind).toBe("query");
    });

    it("includes the question and KPI data in the user message", () => {
      const prompt = buildResultsQueryPrompt("What was the utilisation of Nurse?", queryModel, queryResults);
      const parsed = JSON.parse(prompt.messages[prompt.messages.length - 1].content);
      expect(parsed.question).toBe("What was the utilisation of Nurse?");
      expect(parsed.data.model.name).toBe("Clinic");
      expect(parsed.data.kpis.avgWait).toBe(8.2);
      expect(parsed.data.kpis.served).toBe(45);
      expect(parsed.data.kpis.outcomes[0]).toEqual(expect.objectContaining({ routeLabel: "Exit", count: 12 }));
    });

    it("includes model structure: entity types, queues, state variables", () => {
      const prompt = buildResultsQueryPrompt("How many patients were served?", queryModel, queryResults);
      const parsed = JSON.parse(prompt.messages[prompt.messages.length - 1].content);
      expect(parsed.data.model.entityTypes).toHaveLength(2);
      expect(parsed.data.model.queues[0].name).toBe("Triage Queue");
      expect(parsed.data.model.queues[0].customerType).toBe("Patient");
      expect(parsed.data.model.stateVariables[0].name).toBe("shiftActive");
    });

    it("includes conversation history when provided", () => {
      const history = [
        { role: "user", content: "What was the mean wait?" },
        { role: "assistant", content: "The mean wait was 8.2 minutes." },
      ];
      const prompt = buildResultsQueryPrompt("What about the second queue?", queryModel, queryResults, history);
      expect(prompt.messages).toHaveLength(4);
      expect(prompt.messages[1].content).toBe("What was the mean wait?");
      expect(prompt.messages[2].content).toBe("The mean wait was 8.2 minutes.");
    });

    it("sets a system instruction to only answer from provided data", () => {
      const prompt = buildResultsQueryPrompt("Is the system overloaded?", queryModel, queryResults);
      expect(prompt.messages[0].content).toMatch(/only the provided KPI data/i);
      expect(prompt.messages[0].content).toMatch(/never invent numbers/i);
    });

    it("reports timeSeriesAvailable flag (waitDist removed — percentiles in kpis.queues)", () => {
      const withTimeSeries = buildResultsQueryPrompt("Show me queue trends", queryModel, { ...queryResults, timeSeries: [{ t: 0, queues: {} }] });
      const parsedTs = JSON.parse(withTimeSeries.messages[withTimeSeries.messages.length - 1].content);
      expect(parsedTs.data.timeSeriesAvailable).toBe(true);
      // waitDist omitted from payload to avoid duplicating percentile data already in perQueue/kpis
      expect(parsedTs.data.waitDist).toBeUndefined();

      const enginePerQueue = { "Triage Queue": { blockingCount: 0, balkCount: 0 } };
      const withPerQueue = buildResultsQueryPrompt("Show percentiles", queryModel, { ...queryResults, perQueue: enginePerQueue });
      const parsedPq = JSON.parse(withPerQueue.messages[withPerQueue.messages.length - 1].content);
      expect(parsedPq.data.perQueue).toEqual(enginePerQueue);
    });

    it("includes perQueue blocking/balking data when available", () => {
      const enginePerQueue = { "Triage Queue": { blockingCount: 3, balkCount: 1 } };
      const prompt = buildResultsQueryPrompt("How many balked?", queryModel, { ...queryResults, perQueue: enginePerQueue });
      const parsed = JSON.parse(prompt.messages[prompt.messages.length - 1].content);
      expect(parsed.data.perQueue).toEqual(enginePerQueue);
    });

    it("keeps query prompts within token budget", () => {
      const prompt = buildResultsQueryPrompt("What is the throughput?", queryModel, queryResults);
      expect(promptWordEstimate(prompt)).toBeLessThan(2000);
    });

    it("handles empty question gracefully", () => {
      const prompt = buildResultsQueryPrompt("", queryModel, queryResults);
      const parsed = JSON.parse(prompt.messages[prompt.messages.length - 1].content);
      expect(parsed.question).toBe("");
      expect(parsed.data.kpis.avgWait).toBe(8.2);
      expect(prompt.kind).toBe("query");
    });

    it("handles missing optional results data without error", () => {
      const minimalResults = { summary: { total: 0, served: 0, reneged: 0, avgWait: 0, avgSvc: 0, avgSojourn: 0 } };
      const prompt = buildResultsQueryPrompt("What happened?", queryModel, minimalResults);
      const parsed = JSON.parse(prompt.messages[prompt.messages.length - 1].content);
      expect(parsed.data.kpis.avgWait).toBe(0);
      expect(parsed.data.timeSeriesAvailable).toBe(false);
    });
  });

  describe("Sprint 45 — enriched prompt grounding", () => {
    it("includes maxSojourn and avgWIP in kpis", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 20, served: 18, reneged: 2, avgWait: 8.2, avgSvc: 4.1, avgSojourn: 12.3, maxSojourn: 45.0, avgWIP: 3.2 } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.maxSojourn).toBe(45.0);
      expect(payload.kpis.avgWIP).toBe(3.2);
    });

    it("includes balked count and a balkedNote in kpis when non-zero, distinct from renegedNote", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 20, served: 15, reneged: 2, balked: 3, avgWait: 8.2, avgSvc: 4.1, avgSojourn: 12.3 } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.balked).toBe(3);
      expect(payload.kpis.balkedNote).toMatch(/left without joining a queue/);
      expect(payload.kpis.renegedNote).toMatch(/abandoned the queue/);
      // The old wording described reneged as covering "balked at a full
      // queue" — misleading now that balked is its own tracked outcome.
      expect(payload.kpis.renegedNote).not.toMatch(/balked at a full queue/);
    });

    it("omits balked and balkedNote from kpis when balked is 0", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 20, served: 18, reneged: 2, balked: 0, avgWait: 8.2, avgSvc: 4.1, avgSojourn: 12.3 } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.balked).toBe(0);
      expect(payload.kpis.balkedNote).toBeUndefined();
    });

    it("includes totalCost and costPerServed in kpis when non-zero", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, totalCost: 500, costPerServed: 50 } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.totalCost).toBe(500);
      expect(payload.kpis.costPerServed).toBe(50);
    });

    it("includes containerLevels in kpis when present", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, containerLevels: { Tank: { min: 0, max: 100, avg: 42, final: 60 } } } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.containerLevels).toEqual({ Tank: { min: 0, max: 100, avg: 42, final: 60, capacity: null, initialLevel: null } });
    });

    it("enriches containerLevels with capacity and initialLevel from model.containerTypes", () => {
      const modelWithContainer = { ...model, containerTypes: [{ id: "Tank", capacity: 200, initialLevel: 50 }] };
      const prompt = buildSuggestionPrompt(
        modelWithContainer, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, containerLevels: { Tank: { min: 0, max: 100, avg: 42, final: 60 } } } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.containerLevels).toEqual({ Tank: { min: 0, max: 100, avg: 42, final: 60, capacity: 200, initialLevel: 50 } });
    });

    it("includes per-skill utilisation (as whole percentages) in a resource's kpis entry when present", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, perResource: { Nurse: { total: 2, utilisation: 0.5, skillUtil: { Triage: 0.8, IV: 0.25 } } } } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      const nurse = payload.kpis.resources.find(r => r.name === "Nurse");
      expect(nurse.skillUtil).toEqual({ Triage: 80, IV: 25 });
    });

    it("omits skillUtil from a resource's kpis entry when the resource has no skills", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, perResource: { Nurse: { total: 2, utilisation: 0.5 } } } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      const nurse = payload.kpis.resources.find(r => r.name === "Nurse");
      expect(nurse.skillUtil).toBeUndefined();
    });

    it("includes activityCounts and preemptCounts in kpis when present", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        {
          summary: {
            total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2,
            activityCounts: { assign: { name: "Start Service", count: 7 } },
            preemptCounts: { RepairJob: { total: 4, byReason: { PREEMPT: 3, FAILURE: 1 } } },
          },
        }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.activityCounts).toEqual({ assign: { name: "Start Service", count: 7 } });
      expect(payload.kpis.preemptCounts).toEqual({ RepairJob: { total: 4, byReason: { PREEMPT: 3, FAILURE: 1 } } });
    });

    it("omits activityCounts and preemptCounts from kpis when absent", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.activityCounts).toBeUndefined();
      expect(payload.kpis.preemptCounts).toBeUndefined();
    });

    it("enriches a cEvent with fireCount from summary.activityCounts", () => {
      const modelWithCEvents = { ...model, cEvents: [{ id: "assign", name: "Start Service", effect: "ASSIGN(Main queue, Nurse)" }] };
      const prompt = buildSuggestionPrompt(
        modelWithCEvents, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, activityCounts: { assign: { name: "Start Service", count: 9 } } } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      const cEvent = payload.model.cEvents.find(e => e.name === "Start Service");
      expect(cEvent.fireCount).toBe(9);
    });

    it("omits fireCount from a cEvent when it never fired", () => {
      const modelWithCEvents = { ...model, cEvents: [{ id: "assign", name: "Start Service", effect: "ASSIGN(Main queue, Nurse)" }] };
      const prompt = buildSuggestionPrompt(
        modelWithCEvents, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      const cEvent = payload.model.cEvents.find(e => e.name === "Start Service");
      expect(cEvent.fireCount).toBeUndefined();
    });

    it("includes warnings and phaseCTruncated in kpis when set", () => {
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, phaseCTruncated: true, warnings: ["Phase C truncated after 500 passes"] } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.kpis.warning_phaseCTruncated).toBe(true);
      expect(payload.kpis.warnings).toContain("Phase C truncated after 500 passes");
    });

    it("includes server failure model in entity types", () => {
      const modelWithFailure = {
        ...model,
        entityTypes: [{
          id: "s1", name: "Machine", role: "server", count: 3,
          mtbfDist: "Exponential", mtbfDistParams: { mean: 60 },
          mttrDist: "Exponential", mttrDistParams: { mean: 10 },
        }],
      };
      const prompt = buildSuggestionPrompt(modelWithFailure, {}, { summary: { total: 5, served: 5, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.entityTypes[0].failureModel).toEqual(expect.objectContaining({
        mtbfDist: "Exponential",
        mttrDist: "Exponential",
      }));
    });

    it("includes shift schedule summary for server entity types", () => {
      const modelWithShift = {
        ...model,
        entityTypes: [{
          id: "s1", name: "Clerk", role: "server", count: 1,
          shiftSchedule: [{ time: 0, capacity: 2 }, { time: 480, capacity: 1 }],
        }],
      };
      const prompt = buildSuggestionPrompt(modelWithShift, {}, { summary: { total: 5, served: 5, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.entityTypes[0].shiftSchedule).toBe("2 period(s)");
    });

    it("includes queue overflowDestination when set", () => {
      const modelWithOverflow = {
        ...model,
        queues: [{ id: "q1", name: "Main Queue", discipline: "FIFO", overflowDestination: "Backup Queue" }],
      };
      const prompt = buildSuggestionPrompt(modelWithOverflow, {}, { summary: { total: 5, served: 5, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.queues[0].overflowDestination).toBe("Backup Queue");
    });

    it("includes B-event digest with routing type, loop guard, and balk mode", () => {
      const modelWithEvents = {
        ...model,
        bEvents: [
          {
            id: "b1", name: "Patient Arrives",
            effect: ["ARRIVE(Patient)"],
            defaultQueueName: "Triage",
            loopConfig: { maxLoopCount: 5, exitQueueName: "Exit" },
            balkProbability: 0.2,
            schedules: [{ dist: "Exponential", distParams: { mean: 5 } }],
          },
          {
            id: "b2", name: "Nurse Treats",
            effect: ["COMPLETE(Patient)", "RELEASE(Nurse)"],
            probabilisticRouting: [{ probability: 0.7, queueName: "Recovery" }, { probability: 0.3, queueName: "Discharge" }],
          },
        ],
      };
      const prompt = buildSuggestionPrompt(modelWithEvents, {}, { summary: { total: 5, served: 5, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } });
      const payload = JSON.parse(prompt.messages[1].content);
      const b1 = payload.model.bEvents[0];
      const b2 = payload.model.bEvents[1];
      expect(b1.effectTypes).toContain("ARRIVE");
      expect(b1.loopGuard).toMatch(/max 5x/);
      expect(b1.balkMode).toBe("probability:0.2");
      expect(b1.arrivalStreams).toBe(1);
      expect(b2.routing).toBe("probabilistic");
      expect(b2.effectTypes).toContain("COMPLETE");
    });

    it("includes C-event digest when C-events are present", () => {
      const modelWithCEvents = {
        ...model,
        cEvents: [
          { id: "c1", name: "Check Queue Length", effect: ["SET(alert, 1)"], priority: 1 },
        ],
      };
      const prompt = buildSuggestionPrompt(modelWithCEvents, {}, { summary: { total: 5, served: 5, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.cEvents).toHaveLength(1);
      expect(payload.model.cEvents[0].name).toBe("Check Queue Length");
      expect(payload.model.cEvents[0].effectTypes).toContain("SET");
      expect(payload.model.cEvents[0].priority).toBe(1);
    });

    it("includes state variables in suggestion prompt", () => {
      const modelWithState = {
        ...model,
        stateVariables: [{ name: "priority", initialValue: 0 }, { name: "queueLimit", initialValue: 20 }],
      };
      const prompt = buildSuggestionPrompt(modelWithState, {}, { summary: { total: 5, served: 5, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.stateVariables).toHaveLength(2);
      expect(payload.model.stateVariables[0]).toEqual({ name: "priority", initialValue: 0 });
    });

    it("includes state variables in narrative prompt", () => {
      const modelWithState = {
        ...model,
        stateVariables: [{ name: "shiftMode", initialValue: 1 }],
      };
      const prompt = buildNarrativePrompt(modelWithState, {}, { summary: { total: 5, served: 5, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.stateVariables[0].name).toBe("shiftMode");
    });

    it("narrative prompt includes shiftCapacity windows when servers have shift schedules", () => {
      const modelWithShifts = {
        ...model,
        entityTypes: [
          { id: "srv", name: "Nurse", role: "server", count: "4", attrDefs: [],
            shiftSchedule: [{ time: 0, capacity: 4 }, { time: 480, capacity: 2 }, { time: 960, capacity: 4 }] },
        ],
      };
      const prompt = buildNarrativePrompt(modelWithShifts, { replications: 1, maxSimTime: 1440 }, {
        summary: { total: 20, served: 18, reneged: 0, avgWait: 5, avgSvc: 2, avgSojourn: 7 },
      });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(Array.isArray(payload.shiftCapacity)).toBe(true);
      expect(payload.shiftCapacity[0].resource).toBe("Nurse");
      expect(payload.shiftCapacity[0].windows).toHaveLength(3);
      expect(payload.shiftCapacity[0].windows[0]).toEqual({ time: 0, capacity: 4 });
    });

    it("narrative prompt instruction mentions shift plan when shiftCapacity is present", () => {
      const modelWithShifts = {
        ...model,
        entityTypes: [
          { id: "srv", name: "Doctor", role: "server", count: "2", attrDefs: [],
            shiftSchedule: [{ time: 0, capacity: 2 }, { time: 720, capacity: 1 }] },
        ],
      };
      const prompt = buildNarrativePrompt(modelWithShifts, {}, {
        summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 },
      });
      const instruction = prompt.messages[1].content;
      expect(instruction).toMatch(/shift.*capacity plan|shiftCapacity/i);
    });

    it("narrative prompt omits shiftCapacity when no server has shift schedule", () => {
      const prompt = buildNarrativePrompt(model, {}, {
        summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 },
      });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.shiftCapacity).toBeUndefined();
    });

    it("includes entity anomaly digest when anomalies are present", () => {
      const entitySummary = [
        { id: 1, type: "Patient", stages: [{ stageWait: 50 }] },
        { id: 2, type: "Patient", stages: [{ stageWait: 2 }] },
        { id: 3, type: "Patient", stages: [{ stageWait: 3 }] },
        { id: 4, type: "Patient", stages: [{ stageWait: 2 }] },
        { id: 5, type: "Patient", stages: [{ stageWait: 3 }] },
      ];
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 5, served: 5, reneged: 0, avgWait: 4, avgSvc: 1, avgSojourn: 5 }, entitySummary }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.entityAnomalies).toBeDefined();
      expect(payload.entityAnomalies.anomalyCount).toBe(1);
      expect(payload.entityAnomalies.worstWait).toBe(50);
      expect(payload.entityAnomalies.byType.Patient).toBe(1);
    });

    it("omits entity anomalies when no anomalies exceed threshold", () => {
      const entitySummary = [
        { id: 1, type: "Patient", stages: [{ stageWait: 5 }] },
        { id: 2, type: "Patient", stages: [{ stageWait: 6 }] },
      ];
      const prompt = buildSuggestionPrompt(
        model, {},
        { summary: { total: 2, served: 2, reneged: 0, avgWait: 5.5, avgSvc: 1, avgSojourn: 6.5 }, entitySummary }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.entityAnomalies).toBeUndefined();
    });

    it("narrative prompt mentions phaseCTruncated caveat in instruction", () => {
      const prompt = buildNarrativePrompt(
        model, {},
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2, phaseCTruncated: true } }
      );
      expect(prompt.messages[1].content).toMatch(/Phase C was truncated|caveat/i);
    });

    it("narrative prompt instruction identifies a multi-replication study", () => {
      const prompt = buildNarrativePrompt(
        model,
        { replications: 10, maxSimTime: 200 },
        {
          summary: { total: 50, served: 50, reneged: 0, avgWait: 2, avgSvc: 1, avgSojourn: 3 },
          aggregateStats: {
            "summary.avgWait": { mean: 2, lower: 1.8, upper: 2.2, n: 10 },
          },
        }
      );
      const instruction = prompt.messages[1].content;
      expect(instruction).toMatch(/10-replication study/i);
      expect(instruction).toMatch(/CI/i);
    });

    it("narrative prompt instruction identifies a single-replication run", () => {
      const prompt = buildNarrativePrompt(
        model,
        { replications: 1, maxSimTime: 200 },
        { summary: { total: 20, served: 20, reneged: 0, avgWait: 1, avgSvc: 1, avgSojourn: 2 } }
      );
      const instruction = prompt.messages[1].content;
      expect(instruction).toMatch(/single-replication run/i);
    });

    it("narrative prompt payload includes confidenceIntervals when aggregateStats has n >= 2", () => {
      const prompt = buildNarrativePrompt(
        model,
        { replications: 5, maxSimTime: 100 },
        {
          summary: { total: 30, served: 30, reneged: 0, avgWait: 3, avgSvc: 1 },
          aggregateStats: {
            "summary.avgWait": { mean: 3, lower: 2.5, upper: 3.5, n: 5 },
            "summary.served":   { mean: 30, lower: 28, upper: 32, n: 5 },
          },
        }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(Array.isArray(payload.confidenceIntervals)).toBe(true);
      expect(payload.confidenceIntervals).toHaveLength(2);
      expect(payload.confidenceIntervals[0]).toMatchObject({
        metric: expect.any(String),
        mean: expect.any(Number),
        ci95Lower: expect.any(Number),
        ci95Upper: expect.any(Number),
        n: 5,
      });
    });

    it("narrative prompt payload omits confidenceIntervals for single runs with no aggregateStats", () => {
      const prompt = buildNarrativePrompt(
        model,
        { replications: 1, maxSimTime: 100 },
        { summary: { total: 10, served: 10, reneged: 0, avgWait: 1, avgSvc: 1 } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.confidenceIntervals).toBeUndefined();
    });
  });
});

describe("Sprint 46 — AI apply & verify", () => {
  const goalModel = {
    name: "Clinic",
    goals: [
      { metric: "summary.avgWait", operator: "<", target: 3, label: "Avg wait < 3" },
      { metric: "summary.served", operator: ">=", target: 100, label: "Served >= 100" },
    ],
  };

  describe("buildGoalGaps", () => {
    it("met goal returns met: true", () => {
      const stats = {
        "summary.avgWait": { mean: 2.1, n: 5 },
        "summary.served": { mean: 120, n: 5 },
      };
      const gaps = buildGoalGaps(goalModel, stats);
      expect(gaps[0].met).toBe(true);
      expect(gaps[1].met).toBe(true);
    });

    it("missed goal returns met: false and positive gap", () => {
      const stats = {
        "summary.avgWait": { mean: 4.2, n: 5 },
        "summary.served": { mean: 80, n: 5 },
      };
      const gaps = buildGoalGaps(goalModel, stats);
      expect(gaps[0].met).toBe(false);
      expect(gaps[0].gap).toBeGreaterThan(0);
      expect(gaps[1].met).toBe(false);
    });

    it("null aggregateStats returns met: false", () => {
      const gaps = buildGoalGaps(goalModel, {});
      expect(gaps[0].met).toBe(false);
      expect(gaps[0].current).toBeNull();
      expect(gaps[0].gap).toBeNull();
    });

    it("single-run fallback: uses summary when aggregateStats is empty", () => {
      // Simulates a 1-replication run: aggregateStats is empty but summary has values.
      const summary = { avgWait: 2.1, served: 120 };
      const gaps = buildGoalGaps(goalModel, {}, summary);
      // avgWait goal: metric = "summary.avgWait", target = 3, op = "<"
      // current should fall back to summary.avgWait = 2.1 → MET
      expect(gaps[0].current).toBeCloseTo(2.1);
      expect(gaps[0].met).toBe(true);
      // served goal: metric = "summary.served", target = 100, op = ">="
      // current should fall back to summary.served = 120 → MET
      expect(gaps[1].current).toBeCloseTo(120);
      expect(gaps[1].met).toBe(true);
    });

    it("single-run fallback: missed goal", () => {
      const summary = { avgWait: 5.0, served: 80 };
      const gaps = buildGoalGaps(goalModel, {}, summary);
      expect(gaps[0].met).toBe(false);
      expect(gaps[0].current).toBeCloseTo(5.0);
      expect(gaps[0].gap).toBeCloseTo(2.0); // 5.0 - 3 = 2.0
      expect(gaps[1].met).toBe(false);
    });

    it("resolves avgTimeInSystem goal from aggregateStats", () => {
      const model = { goals: [{ metric: "summary.avgTimeInSystem", operator: "<", target: 10 }] };
      const stats = { "summary.avgTimeInSystem": { mean: 8.5, n: 5 } };
      const gaps = buildGoalGaps(model, stats);
      expect(gaps[0].met).toBe(true);
      expect(gaps[0].current).toBeCloseTo(8.5);
    });

    it("resolves avgTimeInSystem goal from single-run summary", () => {
      const model = { goals: [{ metric: "summary.avgTimeInSystem", operator: "<", target: 10 }] };
      const summary = { avgTimeInSystem: 12.3 };
      const gaps = buildGoalGaps(model, {}, summary);
      expect(gaps[0].met).toBe(false);
      expect(gaps[0].current).toBeCloseTo(12.3);
    });

    it("resolves balked goal from aggregateStats", () => {
      const model = { goals: [{ metric: "summary.balked", operator: "<", target: 10 }] };
      const stats = { "summary.balked": { mean: 4, n: 5 } };
      const gaps = buildGoalGaps(model, stats);
      expect(gaps[0].met).toBe(true);
      expect(gaps[0].current).toBeCloseTo(4);
    });

    it("resolves balked goal from single-run summary", () => {
      const model = { goals: [{ metric: "summary.balked", operator: "<", target: 10 }] };
      const summary = { balked: 15 };
      const gaps = buildGoalGaps(model, {}, summary);
      expect(gaps[0].met).toBe(false);
      expect(gaps[0].current).toBeCloseTo(15);
    });

    it("resolves servedRatio goal from aggregateStats", () => {
      const model = { goals: [{ metric: "summary.servedRatio", operator: ">=", target: 0.95 }] };
      const stats = { "summary.servedRatio": { mean: 0.97, n: 5 } };
      const gaps = buildGoalGaps(model, stats);
      expect(gaps[0].met).toBe(true);
      expect(gaps[0].current).toBeCloseTo(0.97);
    });

    it("resolves servedRatio goal from single-run summary", () => {
      const model = { goals: [{ metric: "summary.servedRatio", operator: ">=", target: 0.95 }] };
      const summary = { servedRatio: 0.88 };
      const gaps = buildGoalGaps(model, {}, summary);
      expect(gaps[0].met).toBe(false);
      expect(gaps[0].current).toBeCloseTo(0.88);
    });

    it("resolves a queue-scoped maxWIP goal from runtimeMetrics.max_queue_length_by_queue", () => {
      const model = {
        goals: [{
          metric: "summary.maxWIP",
          operator: "<=",
          target: 15,
          scope: { type: "queue", id: "q1", name: "Voucher queue" },
        }],
      };
      const summary = {
        runtimeMetrics: { max_queue_length_by_queue: { "Voucher queue": 12 } },
      };
      const gaps = buildGoalGaps(model, {}, summary);
      expect(gaps[0].current).toBe(12);
      expect(gaps[0].met).toBe(true);
    });

    it("matches queue-scoped maxWIP goal case/whitespace-insensitively by name", () => {
      const model = {
        goals: [{
          metric: "summary.maxWIP",
          operator: "<=",
          target: 15,
          scope: { type: "queue", id: "q1", name: " voucher queue " },
        }],
      };
      const summary = {
        runtimeMetrics: { max_queue_length_by_queue: { "Voucher Queue": 20 } },
      };
      const gaps = buildGoalGaps(model, {}, summary);
      expect(gaps[0].current).toBe(20);
      expect(gaps[0].met).toBe(false);
    });

    it("resolves a container.minLevel goal, normalizing to the engine's actual 'min' field (regression: examples/bike-shop.json's own goal)", () => {
      const model = {
        goals: [{
          metric: "container.minLevel",
          operator: ">",
          target: 0,
          scope: { type: "container", id: "BikesAvailable", name: "BikesAvailable" },
        }],
      };
      const summary = { containerLevels: { BikesAvailable: { min: 0, max: 15, avg: 6, final: 5 } } };
      const gaps = buildGoalGaps(model, {}, summary);
      expect(gaps[0].current).toBe(0);
      expect(gaps[0].met).toBe(false); // 0 > 0 is false — pool fully emptied at some point
    });

    it("resolves a resource-scoped utilisation goal from summary.perResource", () => {
      const model = {
        goals: [{
          metric: "resource.utilisation",
          operator: "<",
          target: 0.9,
          scope: { type: "resource", id: "et_staff", name: "Staff" },
        }],
      };
      const summary = { perResource: { Staff: { utilisation: 0.4, calendarUtilisation: 0.63 } } };
      const gaps = buildGoalGaps(model, {}, summary);
      expect(gaps[0].current).toBe(0.63); // prefers calendarUtilisation
      expect(gaps[0].met).toBe(true);
    });
  });

  // Regression coverage for the "N/N meet all goals" bug: evaluateSweepPointGoals
  // used to only resolve unscoped, non-percentile goals — every scoped goal
  // (the only kind most real models have, e.g. examples/bike-shop.json) was
  // silently skipped, so `feasible` was always true regardless of the point's
  // actual results.
  describe("evaluateSweepPointGoals", () => {
    it("a scoped goal that is met makes the point feasible", () => {
      const goals = [{
        label: "Staff util under 90%", metric: "resource.utilisation", target: 0.9, operator: "<",
        scope: { type: "resource", id: "et_staff", name: "Staff" },
      }];
      const aggregateStats = { "resource.utilisation.Staff": { mean: 0.5, n: 5 } };
      const { feasible, gaps } = evaluateSweepPointGoals(goals, aggregateStats);
      expect(feasible).toBe(true);
      expect(gaps[0].current).toBe(0.5);
      expect(gaps[0].met).toBe(true);
    });

    it("a scoped goal that is missed makes the point infeasible (this is the bug that was always reporting true)", () => {
      const goals = [{
        label: "Staff util under 90%", metric: "resource.utilisation", target: 0.9, operator: "<",
        scope: { type: "resource", id: "et_staff", name: "Staff" },
      }];
      const aggregateStats = { "resource.utilisation.Staff": { mean: 0.95, n: 5 } };
      const { feasible, gaps } = evaluateSweepPointGoals(goals, aggregateStats);
      expect(feasible).toBe(false);
      expect(gaps[0].met).toBe(false);
    });

    it("a mix of scoped and unscoped goals: one missed goal (of either kind) makes the point infeasible", () => {
      const goals = [
        { metric: "summary.avgWait", target: 5, operator: "<" },
        {
          metric: "summary.avgWait", target: 30, operator: "<",
          scope: { type: "queue", id: "q_repair", name: "Repair Queue" },
        },
      ];
      const aggregateStats = {
        "summary.avgWait": { mean: 2, n: 5 },
        "queue.avgWait.q_repair": { mean: 45, n: 5 }, // misses target of 30
      };
      const { feasible } = evaluateSweepPointGoals(goals, aggregateStats);
      expect(feasible).toBe(false);
    });

    it("a goal with no resolvable current value doesn't count against feasibility", () => {
      const goals = [{
        metric: "resource.utilisation", target: 0.9, operator: "<",
        scope: { type: "resource", id: "et_staff", name: "Staff" },
      }];
      // No aggregateStats entry for this scope at all.
      const { feasible, gaps } = evaluateSweepPointGoals(goals, {});
      expect(gaps[0].current).toBeNull();
      expect(gaps[0].met).toBeNull();
      expect(feasible).toBeNull(); // "unknown", not silently true
    });

    it("no goals at all returns feasible: null", () => {
      expect(evaluateSweepPointGoals([], {})).toEqual({ feasible: null, gaps: [] });
    });

    it("percentile-operator goals are excluded from evaluation (no raw sample retained per sweep point)", () => {
      const goals = [{
        metric: "summary.avgWait", target: 30, operator: "p90",
        scope: { type: "queue", id: "q_repair", name: "Repair Queue" },
      }];
      const { feasible, gaps } = evaluateSweepPointGoals(goals, { "queue.avgWait.q_repair": { mean: 45 } });
      expect(gaps[0].current).toBeNull();
      expect(feasible).toBeNull();
    });
  });

  describe("parseSuggestionResponse", () => {
    it("extracts JSON from markdown code fences", () => {
      const text = '```json\n{"analysis":"test analysis","suggestions":[{"rank":1,"constraint":"avgWait = 4.2 (goal: < 3)","cause":"high util","change":{"type":"entityTypeCount","target":"Nurse","from":2,"to":3},"predicted":"~2 min","goalImpact":"MET","confidence":"high"}]}\n```';
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBe("test analysis");
      expect(result.suggestions).toHaveLength(1);
      expect(result.suggestions[0].rank).toBe(1);
      expect(result.suggestions[0].change.type).toBe("entityTypeCount");
    });

    it("falls back to analysis text when no JSON", () => {
      const text = "Consider adding more servers to reduce wait times.";
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBe(text);
      expect(result.suggestions).toHaveLength(0);
    });

    it("handles malformed JSON gracefully", () => {
      const text = "```json\n{broken json here\n```";
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBeTruthy();
      expect(result.suggestions).toHaveLength(0);
    });

    it("keeps the narrative and strips an incomplete trailing json fence", () => {
      const text = `## What Happened

Queues are overloaded and throughput is below target.

\`\`\`json
{"analysis":"summary","suggestions":[{"rank":1,"goalImpact":"Mean train time": "moderate"}]}`;
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toContain("## What Happened");
      expect(result.analysis).toContain("Queues are overloaded");
      expect(result.analysis).not.toContain("```json");
      expect(result.analysis).not.toContain('"suggestions"');
      expect(result.suggestions).toHaveLength(0);
    });

    it("repairs a missing ': ' between the first key and its value (reported live bug)", () => {
      // Reproduces a real observed LLM slip: the model emitted `"analysis` immediately
      // followed by its markdown value, dropping the closing quote + colon + opening
      // quote that should separate the key from the value. Without a repair, this
      // fails every JSON.parse attempt and the raw, still-escaped JSON text (literal
      // \n and all) is shown to the user instead of the parsed narrative.
      const text = '{ "analysis## What Happened\\n\\nStaff utilisation stands at 62%, comfortably below the 90% goal.\\n\\n## What to Change\\n\\nNo immediate changes are required.", "suggestions": [] }';
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBe("## What Happened\n\nStaff utilisation stands at 62%, comfortably below the 90% goal.\n\n## What to Change\n\nNo immediate changes are required.");
      expect(result.analysis).not.toContain('"analysis');
      expect(result.suggestions).toHaveLength(0);
    });

    it("does not touch a well-formed 'analysis' key (no false-positive rewrite)", () => {
      const text = '{"analysis":"Everything nominal.","suggestions":[]}';
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBe("Everything nominal.");
    });

    it("parses a complete JSON envelope inside an unclosed ```json fence", () => {
      const text = '```json\n{"analysis":"## What Happened\\nQueues are fine.","suggestions":[{"rank":1,"cause":"c","change":{"type":"entityTypeCount","target":"Nurse","from":2,"to":3},"predicted":"p","goalImpact":"g","confidence":"high"}]}';
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBe("## What Happened\nQueues are fine.");
      expect(result.suggestions).toHaveLength(1);
      expect(result.suggestions[0].change.to).toBe(3);
    });

    it("recovers earlier suggestions from an unclosed fence truncated mid-suggestion", () => {
      const text = '```json\n{"analysis":"## What Happened\\nQueue is busy.","suggestions":[{"rank":1,"cause":"c","change":{"type":"entityTypeCount","target":"Nurse","from":2,"to":3},"predicted":"p","goalImpact":"g","confidence":"high"},{"rank":2,"cause":"tr';
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBe("## What Happened\nQueue is busy.");
      expect(result.suggestions).toHaveLength(1);
      expect(result.suggestions[0].rank).toBe(1);
    });

    it("salvages analysis text from damaged JSON instead of showing raw JSON", () => {
      const text = '{ "analysis": "## What Happened\\nThe photographer is busy.", "suggestions": [ { "rank": 1, "change": { "type": "entityTypeCount"';
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBe("## What Happened\nThe photographer is busy.");
      expect(result.analysis).not.toContain('"analysis"');
      expect(result.suggestions).toHaveLength(0);
      expect(result.incomplete).toBe(true);
    });

    it("returns a readable message rather than raw JSON when the envelope is unrecoverable", () => {
      const text = '{ "suggestions": [ { "rank": 1, "broken';
      const result = parseSuggestionResponse(text);
      expect(result.analysis).toBeTruthy();
      expect(result.analysis).not.toContain("{");
      expect(result.analysis).not.toContain('"suggestions"');
      expect(result.suggestions).toHaveLength(0);
      expect(result.incomplete).toBe(true);
    });
  });

  describe("applySuggestionPatch", () => {
    const baseModel = {
      entityTypes: [{ id: "e1", name: "Nurse", role: "server", count: 2 }],
      queues: [{ id: "q1", name: "Main queue", capacity: 10 }],
      stateVariables: [{ id: "v1", name: "shiftActive", initialValue: 1 }],
    };

    it("entityTypeCount changes correct entity", () => {
      const patched = applySuggestionPatch(baseModel, { type: "entityTypeCount", target: "Nurse", from: 2, to: 3 });
      expect(patched.entityTypes[0].count).toBe(3);
    });

    it("queueCapacity changes correct queue", () => {
      const patched = applySuggestionPatch(baseModel, { type: "queueCapacity", target: "Main queue", from: 10, to: 20 });
      expect(patched.queues[0].capacity).toBe(20);
    });

    it("stateVariable changes initial value", () => {
      const patched = applySuggestionPatch(baseModel, { type: "stateVariable", target: "shiftActive", from: 1, to: 0 });
      expect(patched.stateVariables[0].initialValue).toBe(0);
    });

    it("unknown target returns model unchanged (no crash)", () => {
      const patched = applySuggestionPatch(baseModel, { type: "entityTypeCount", target: "Doctor", from: 1, to: 2 });
      expect(patched.entityTypes[0].count).toBe(2);
    });

    it("does not mutate original model", () => {
      const original = JSON.parse(JSON.stringify(baseModel));
      applySuggestionPatch(baseModel, { type: "entityTypeCount", target: "Nurse", from: 2, to: 5 });
      expect(baseModel.entityTypes[0].count).toBe(original.entityTypes[0].count);
    });
  });

  describe("buildSuggestionPrompt — Sprint 46", () => {
    const modelWithGoals = {
      name: "Clinic",
      description: "A small clinic.",
      goals: [{ metric: "summary.avgWait", operator: "<", target: 3, label: "Avg wait < 3 min" }],
      entityTypes: [{ id: "e1", name: "Nurse", role: "server", count: 2 }],
      queues: [{ id: "q1", name: "Main queue", discipline: "FIFO" }],
      stateVariables: [],
    };

    it("includes goalGaps in payload when goals exist", () => {
      const prompt = buildSuggestionPrompt(
        modelWithGoals,
        { warmupPeriod: 10, maxSimTime: 200, replications: 3, seed: 42 },
        { aggregateStats: { "summary.avgWait": { mean: 4.2, n: 3 } } }
      );
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.goalGaps).toBeDefined();
      expect(payload.model.goalGaps[0].met).toBe(false);
      expect(payload.model.goalGaps[0].current).toBe(4.2);
    });

    it("system prompt contains 'binding constraint'", () => {
      const prompt = buildSuggestionPrompt(modelWithGoals, {}, {});
      expect(prompt.messages[0].content).toMatch(/binding constraint/i);
    });
  });

  describe("notes — flows into AI prompt payloads alongside description", () => {
    const modelWithNotes = {
      ...model,
      notes: "Internal caveat: triage queue capacity is a placeholder.",
    };

    it("includes notes in buildNarrativePrompt payload", () => {
      const prompt = buildNarrativePrompt(modelWithNotes, {}, { summary: { avgWait: 1, avgSvc: 1 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.notes).toBe(modelWithNotes.notes);
    });

    it("includes notes in buildSuggestionPrompt payload", () => {
      const prompt = buildSuggestionPrompt(modelWithNotes, {}, {});
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.notes).toBe(modelWithNotes.notes);
    });

    it("includes notes in buildExplainResultsPrompt payload", () => {
      const prompt = buildExplainResultsPrompt(modelWithNotes, {}, { summary: { avgWait: 1, avgSvc: 1 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.notes).toBe(modelWithNotes.notes);
    });

    it("includes notes in buildResultsQueryPrompt payload", () => {
      const prompt = buildResultsQueryPrompt("What is the average wait?", modelWithNotes, { summary: { avgWait: 1 } });
      const parsed = JSON.parse(prompt.messages[prompt.messages.length - 1].content);
      expect(parsed.data.model.notes).toBe(modelWithNotes.notes);
    });

    it("includes notes in buildPlanRefinementPrompt payload", () => {
      const prompt = buildPlanRefinementPrompt(modelWithNotes, {}, { summary: { avgWait: 1, avgSvc: 1 } });
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.notes).toBe(modelWithNotes.notes);
    });

    it("defaults notes to an empty string when absent from the model", () => {
      const prompt = buildSuggestionPrompt(model, {}, {});
      const payload = JSON.parse(prompt.messages[1].content);
      expect(payload.model.notes).toBe("");
    });
  });
});

// ── Sprint 70 — Constrained Plan Refinement ──────────────────────────────────

const scheduleModel = {
  name: "Clinic with Schedule",
  description: "A clinic with a loaded shift schedule.",
  entityTypes: [
    { id: "e1", name: "Nurse", role: "server", count: 2 },
  ],
  queues: [{ id: "q1", name: "Waiting", discipline: "FIFO" }],
  schedules: [
    { id: "sched-1", eventId: "sched-1", startTime: 0, endTime: 480, resourceType: "Nurse", count: 2 },
    { id: "sched-2", eventId: "sched-2", startTime: 480, endTime: 960, resourceType: "Nurse", count: 1 },
  ],
  goals: [
    { metric: "summary.avgWait", operator: "<", target: 5, label: "Avg wait < 5 min" },
  ],
};

const scheduleResults = {
  summary: { total: 50, served: 45, reneged: 5, avgWait: 7.2, avgSvc: 3.0, avgSojourn: 10.2 },
  aggregateStats: { "summary.avgWait": { mean: 7.2, n: 3 } },
  waitDist: {},
};

describe("Sprint 70 — buildPlanRefinementPrompt", () => {
  it("returns a valid messages array with system and user roles", () => {
    const prompt = buildPlanRefinementPrompt(scheduleModel, {}, scheduleResults);
    expect(Array.isArray(prompt.messages)).toBe(true);
    expect(prompt.messages[0].role).toBe("system");
    expect(prompt.messages[1].role).toBe("user");
    expect(prompt.max_tokens).toBe(1800);
  });

  it("user message includes schedule digest when model has schedules", () => {
    const prompt = buildPlanRefinementPrompt(scheduleModel, {}, scheduleResults);
    const payload = JSON.parse(prompt.messages[1].content);
    expect(Array.isArray(payload.scheduleDigest)).toBe(true);
    expect(payload.scheduleDigest.length).toBe(2);
    expect(payload.scheduleDigest[0].eventId).toBe("sched-1");
    expect(payload.scheduleDigest[0].startTime).toBe(0);
    expect(payload.scheduleDigest[0].endTime).toBe(480);
  });

  it("user message includes goal gaps when goals are defined", () => {
    const prompt = buildPlanRefinementPrompt(scheduleModel, {}, scheduleResults);
    const payload = JSON.parse(prompt.messages[1].content);
    expect(Array.isArray(payload.goalGaps)).toBe(true);
    expect(payload.goalGaps.length).toBeGreaterThan(0);
    expect(payload.goalGaps[0].metric).toBe("summary.avgWait");
    expect(payload.goalGaps[0].met).toBe(false);
  });

  it("assembled payload does not exceed 2000 words (truncateWords applied)", () => {
    const prompt = buildPlanRefinementPrompt(scheduleModel, {}, scheduleResults);
    const wordCount = prompt.messages[1].content.split(/\s+/).filter(Boolean).length;
    expect(wordCount).toBeLessThanOrEqual(2000);
  });

  it("kpiSummary carries balkCount/blockingCount per queue (previously dropped even though extractQueues computes them)", () => {
    const resultsWithRejections = { ...scheduleResults, perQueue: { "Main queue": { balkCount: 4, blockingCount: 2 } } };
    const modelWithQueue = { ...scheduleModel, queues: [{ id: "q1", name: "Main queue" }] };
    const prompt = buildPlanRefinementPrompt(modelWithQueue, {}, resultsWithRejections);
    const payload = JSON.parse(prompt.messages[1].content);
    const q = payload.kpiSummary.find(k => k.name === "Main queue");
    expect(q.balkCount).toBe(4);
    expect(q.blockingCount).toBe(2);
  });

  it("payload includes containerLevels when the run has container data, omits it otherwise", () => {
    const modelWithContainer = { ...scheduleModel, containerTypes: [{ id: "Tank", capacity: 200, initialLevel: 50 }] };
    const resultsWithContainer = { ...scheduleResults, summary: { ...scheduleResults.summary, containerLevels: { Tank: { min: 0, max: 100, avg: 42, final: 60 } } } };
    const withContainer = buildPlanRefinementPrompt(modelWithContainer, {}, resultsWithContainer);
    const payloadWith = JSON.parse(withContainer.messages[1].content);
    expect(payloadWith.containerLevels).toEqual({ Tank: { min: 0, max: 100, avg: 42, final: 60, capacity: 200, initialLevel: 50 } });

    const without = buildPlanRefinementPrompt(scheduleModel, {}, scheduleResults);
    const payloadWithout = JSON.parse(without.messages[1].content);
    expect(payloadWithout.containerLevels).toBeUndefined();
  });

  it("system prompt contains the string 'hard constraints'", () => {
    const prompt = buildPlanRefinementPrompt(scheduleModel, {}, scheduleResults);
    expect(prompt.messages[0].content).toMatch(/hard constraints/i);
  });

  it("works with empty model and results (no crash)", () => {
    const prompt = buildPlanRefinementPrompt({}, {}, {});
    expect(Array.isArray(prompt.messages)).toBe(true);
    expect(prompt.messages[0].role).toBe("system");
  });
});

describe("Sprint 70 — parsePlanRefinementResponse", () => {
  const validJson = JSON.stringify({
    analysis: "The schedule has a gap during peak hours.",
    recommendations: [
      {
        rank: 1,
        targetScheduleId: "sched-1",
        change: "Extend morning shift by 1 hour",
        rationale: "Reduces queue length at peak",
        goalImpact: "Avg wait expected to drop from 7.2 to 4.8",
        feasible: true,
        revisedEntry: { id: "sched-1", startTime: 0, endTime: 540, count: 2 },
      },
    ],
    infeasibleGoals: [],
  });

  it("correctly extracts recommendations array from valid fenced JSON block", () => {
    const text = `\`\`\`json\n${validJson}\n\`\`\``;
    const result = parsePlanRefinementResponse(text);
    expect(result.analysis).toBe("The schedule has a gap during peak hours.");
    expect(result.recommendations).toHaveLength(1);
    expect(result.recommendations[0].rank).toBe(1);
    expect(result.recommendations[0].targetScheduleId).toBe("sched-1");
    expect(result.infeasibleGoals).toHaveLength(0);
  });

  it("returns graceful fallback when JSON block is absent", () => {
    const text = "The schedule needs adjustment.";
    const result = parsePlanRefinementResponse(text);
    expect(result.analysis).toBe(text);
    expect(result.recommendations).toHaveLength(0);
    expect(result.infeasibleGoals).toHaveLength(0);
  });

  it("returns graceful fallback when JSON is malformed", () => {
    const text = "```json\n{broken json here\n```";
    const result = parsePlanRefinementResponse(text);
    expect(result.analysis).toBeTruthy();
    expect(result.recommendations).toHaveLength(0);
    expect(result.infeasibleGoals).toHaveLength(0);
  });

  it("repairs a missing ': ' between the 'analysis' key and its value (same class of bug as parseSuggestionResponse)", () => {
    const text = '```json\n{ "analysisSchedule looks tight during peak hours.", "recommendations": [], "infeasibleGoals": [] }\n```';
    const result = parsePlanRefinementResponse(text);
    expect(result.analysis).toBe("Schedule looks tight during peak hours.");
    expect(result.analysis).not.toContain('"analysis');
  });

  it("feasible field is correctly parsed as boolean on each card", () => {
    const withFeasibility = JSON.stringify({
      analysis: "Analysis text",
      recommendations: [
        { rank: 1, targetScheduleId: "s1", change: "x", rationale: "r", goalImpact: "i", feasible: true, revisedEntry: {} },
        { rank: 2, targetScheduleId: "s2", change: "y", rationale: "r", goalImpact: "i", feasible: false, revisedEntry: {} },
      ],
      infeasibleGoals: [{ goalLabel: "Goal A", reason: "Capacity limit" }],
    });
    const result = parsePlanRefinementResponse(`\`\`\`json\n${withFeasibility}\n\`\`\``);
    expect(typeof result.recommendations[0].feasible).toBe("boolean");
    expect(result.recommendations[0].feasible).toBe(true);
    expect(result.recommendations[1].feasible).toBe(false);
    expect(result.infeasibleGoals[0].goalLabel).toBe("Goal A");
  });
});

describe("Sprint 70 — applySchedulePatch", () => {
  const baseModel = {
    schedules: [
      { id: "sched-1", startTime: 0, endTime: 480, count: 2 },
      { id: "sched-2", startTime: 480, endTime: 960, count: 1 },
    ],
    shiftSchedules: [
      { id: "shift-1", startTime: 0, endTime: 240, count: 3 },
    ],
  };

  const card = {
    targetScheduleId: "sched-1",
    revisedEntry: { id: "sched-1", startTime: 0, endTime: 540, count: 2 },
  };

  it("returns a deep clone (patched model !== original model)", () => {
    const result = applySchedulePatch(baseModel, card);
    expect(result).not.toBe(baseModel);
    expect(result.schedules).not.toBe(baseModel.schedules);
  });

  it("correctly replaces matched schedule entry by id", () => {
    const result = applySchedulePatch(baseModel, card);
    expect(result.schedules[0].endTime).toBe(540);
    expect(result.schedules[1].endTime).toBe(960);
  });

  it("correctly patches shiftSchedules when id matches there", () => {
    const shiftCard = {
      targetScheduleId: "shift-1",
      revisedEntry: { id: "shift-1", startTime: 0, endTime: 300, count: 3 },
    };
    const result = applySchedulePatch(baseModel, shiftCard);
    expect(result.shiftSchedules[0].endTime).toBe(300);
  });

  it("throws descriptive error when targetScheduleId is not found", () => {
    expect(() => applySchedulePatch(baseModel, { targetScheduleId: "nonexistent", revisedEntry: {} }))
      .toThrow(/nonexistent/);
  });

  it("does not mutate the input model", () => {
    const original = JSON.parse(JSON.stringify(baseModel));
    applySchedulePatch(baseModel, card);
    expect(baseModel.schedules[0].endTime).toBe(original.schedules[0].endTime);
  });
});

describe("buildComparisonPrompt — structural diff", () => {
  const clinicModel = {
    name: "Clinic",
    entityTypes: [{ name: "Nurse", role: "server", count: 2 }],
    queues: [{ name: "Main", discipline: "FIFO", capacity: null }],
    bEvents: [{ id: "be-1" }],
  };

  it("structuralNote says identical when both models are the same structure", () => {
    const prompt = buildComparisonPrompt("Clinic", {}, {}, clinicModel, clinicModel);
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.structuralNote).toMatch(/identical model structure/i);
  });

  it("system prompt tells LLM not to speculate about structural differences when identical", () => {
    const prompt = buildComparisonPrompt("Clinic", {}, {}, clinicModel, clinicModel);
    expect(prompt.messages[0].content).toMatch(/identical/i);
    expect(prompt.messages[0].content).toMatch(/do not speculate/i);
  });

  it("structuralNote lists entity count change when models differ", () => {
    const modelB = { ...clinicModel, entityTypes: [{ name: "Nurse", role: "server", count: 3 }] };
    const prompt = buildComparisonPrompt("Clinic", {}, {}, clinicModel, modelB);
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.structuralNote).toMatch(/count: 2 → 3/);
  });

  it("structuralNote notes missing structural data when modelB is null", () => {
    const prompt = buildComparisonPrompt("Clinic", {}, {}, clinicModel, null);
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.structuralNote).toMatch(/not available/i);
  });

  it("structuralNote reports added entity type when present in B only", () => {
    const modelB = {
      ...clinicModel,
      entityTypes: [
        { name: "Nurse", role: "server", count: 2 },
        { name: "Doctor", role: "server", count: 1 },
      ],
    };
    const prompt = buildComparisonPrompt("Clinic", {}, {}, clinicModel, modelB);
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.structuralNote).toMatch(/Doctor.*Option B only/i);
  });

  it("instruction tells LLM to make structure identical clear when it is", () => {
    const prompt = buildComparisonPrompt("Clinic", {}, {}, clinicModel, clinicModel);
    const userContent = prompt.messages[1].content;
    expect(userContent).toMatch(/model structure is identical/i);
  });

  it("backward-compatible: works with no model args (no structural data)", () => {
    const prompt = buildComparisonPrompt("Clinic", { label: "A" }, { label: "B" });
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.structuralNote).toMatch(/not available/i);
    expect(payload.runA.label).toBe("A");
    expect(payload.runB.label).toBe("B");
  });
});

describe("explain prompt token budget", () => {
  it("buildExplainResultsPrompt max_tokens is at least 1500 to fit narrative + JSON block", () => {
    const prompt = buildExplainResultsPrompt(
      { name: "Test", entityTypes: [], queues: [] },
      { maxSimTime: 480 },
      { summary: { total: 100, served: 90, avgWait: 5, avgSvc: 2 } }
    );
    expect(prompt.max_tokens).toBeGreaterThanOrEqual(1500);
  });

  it("buildExplainResultsPrompt instruction asks for JSON-formatted suggestions block", () => {
    const prompt = buildExplainResultsPrompt(
      { name: "Test", entityTypes: [], queues: [] },
      {},
      {}
    );
    const userContent = prompt.messages[1].content;
    expect(userContent).toMatch(/json/i);
    expect(userContent).toMatch(/suggestions/i);
    expect(userContent).toMatch(/What Happened/i);
  });
});

// Regression coverage for the "batch analysis makes up numbers" bug: makeMessages()
// truncates the JSON payload at a fixed word count with no regard for structure, so a
// model large enough to push the payload past that budget could silently lose
// aggregateStats/goalGaps — the exact validated figures NO_INVENTED_METRICS_GUARDRAIL
// tells the LLM to cite — leaving the LLM to invent them instead. Two things are
// asserted: (1) a realistically large model's prompt is not truncated at all under the
// current budget, and (2) even if the budget is exceeded by an extreme model, the
// small fixed-size validated fields are ordered ahead of the large per-queue/resource
// data so they survive the cut.
describe("large-model prompt payloads keep aggregateStats/goalGaps", () => {
  function makeLargeModel(n) {
    return {
      name: "Large synthetic model",
      goals: [{ label: "Utilisation goal", scope: { id: "r0", name: "Resource0", type: "resource" }, metric: "resource.utilisation", target: 0.85, operator: "<" }],
      entityTypes: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `Resource${i}`, role: "server", count: 3 + (i % 4) })),
      queues: Array.from({ length: n }, (_, i) => ({ id: `q${i}`, name: `Queue${i}`, capacity: 20 + i })),
      stateVariables: [],
      bEvents: Array.from({ length: Math.ceil(n / 2) }, (_, i) => ({ id: `b${i}`, name: `Arrival${i}`, dist: "exponential", distParams: { rate: 0.3 + i * 0.01 } })),
      cEvents: Array.from({ length: Math.ceil(n / 2) }, (_, i) => ({ id: `c${i}`, name: `Service${i}`, dist: "normal", distParams: { mean: 10 + i, sd: 2 } })),
    };
  }

  function makeLargeCombinedResult(model) {
    const perQueue = {};
    const waitDist = {};
    for (const q of model.queues) {
      perQueue[q.name] = { avgWait: 5.3, maxDepth: 12, avgDepth: 3.2, blocked: 4, balked: 2 };
      waitDist[q.name] = { n: 200, mean: 5.3, p50: 4.1, p90: 11.2, p95: 14.0, p99: 20.1 };
    }
    const perResource = {};
    for (const r of model.entityTypes) {
      perResource[r.name] = { utilisation: 62, calendarUtilisation: 58, idleCount: 4, busyCount: 30 };
    }
    const summary = {
      avgWait: 6.1, avgSvc: 9.4, avgSojourn: 15.5, served: 980, reneged: 12, balked: 8,
      total: 1000, servedRatio: 0.98, totalCost: 45210, costPerServed: 46.1, avgWIP: 22.4,
      perQueue, perResource,
    };
    return { summary, waitDist, perQueue, perResource, aggregateStats: {} };
  }

  function makeAggregateStats() {
    const stats = {};
    for (const m of ["summary.avgWait", "summary.avgSvc", "summary.avgSojourn", "summary.served", "summary.reneged", "summary.totalCost", "summary.costPerServed"]) {
      stats[m] = { n: 20, mean: 12.3, lower: 10.1, upper: 14.5 };
    }
    return stats;
  }

  it("buildBatchAnalysisPrompt: a realistically large model is not truncated and keeps aggregateStats/goalGaps", () => {
    const largeModel = makeLargeModel(25);
    const combinedResult = makeLargeCombinedResult(largeModel);
    const aggregateStats = makeAggregateStats();
    const ciSummary = { finalReps: 20, converged: true, relativeHalfWidth: 4.2, kpiPath: "summary.avgWait", ci: { mean: 12, lower: 10, upper: 14, halfWidth: 2 } };
    const prompt = buildBatchAnalysisPrompt(largeModel, combinedResult, aggregateStats, ciSummary, "pro");
    const userContent = prompt.messages[1].content;
    expect(userContent.trim().endsWith("...")).toBe(false);
    expect(userContent).toContain('"aggregateStats"');
    expect(userContent).toContain('"goalGaps"');
  });

  it("buildExplainResultsPrompt: a realistically large model is not truncated and keeps aggregateStats/goalGaps", () => {
    const largeModel = makeLargeModel(25);
    const combinedResult = makeLargeCombinedResult(largeModel);
    const aggregateStats = makeAggregateStats();
    const prompt = buildExplainResultsPrompt(largeModel, {}, { ...combinedResult, aggregateStats }, []);
    const userContent = prompt.messages[1].content;
    expect(userContent.trim().endsWith("...")).toBe(false);
    expect(userContent).toContain('"aggregateStats"');
    expect(userContent).toContain('"goalGaps"');
  });

  it("buildBatchAnalysisPrompt: even an extreme model that exceeds the word budget keeps aggregateStats/goalGaps ahead of the cut", () => {
    // Large enough to exceed MAX_PROMPT_WORDS (20000) even after the budget increase —
    // proves the defense-in-depth key ordering, not just the raised budget.
    const hugeModel = makeLargeModel(300);
    const combinedResult = makeLargeCombinedResult(hugeModel);
    const aggregateStats = makeAggregateStats();
    const ciSummary = { finalReps: 20, converged: true, relativeHalfWidth: 4.2, kpiPath: "summary.avgWait", ci: { mean: 12, lower: 10, upper: 14, halfWidth: 2 } };
    const prompt = buildBatchAnalysisPrompt(hugeModel, combinedResult, aggregateStats, ciSummary, "pro");
    const userContent = prompt.messages[1].content;
    expect(userContent.trim().endsWith("...")).toBe(true); // sanity: this test model really does exceed the budget
    expect(userContent).toContain('"aggregateStats"');
    expect(userContent).toContain('"goalGaps"');
  });

  it("buildReportRecommendationsPrompt keeps aggregateStats/goalGaps ahead of the per-queue/resource arrays", () => {
    const largeModel = makeLargeModel(25);
    const combinedResult = makeLargeCombinedResult(largeModel);
    const aggregateStats = makeAggregateStats();
    const prompt = buildReportRecommendationsPrompt(largeModel, { ...combinedResult, aggregateStats });
    const userContent = prompt.messages[1].content;
    const aggIdx = userContent.indexOf('"aggregateStats"');
    const queuesIdx = userContent.indexOf('"queues"');
    expect(aggIdx).toBeGreaterThan(-1);
    expect(queuesIdx).toBeGreaterThan(-1);
    expect(aggIdx).toBeLessThan(queuesIdx);
  });

  it("buildNarrativePrompt keeps goalGaps ahead of the per-queue kpis/perQueue data", () => {
    const largeModel = makeLargeModel(25);
    const combinedResult = makeLargeCombinedResult(largeModel);
    const aggregateStats = makeAggregateStats();
    const prompt = buildNarrativePrompt(largeModel, {}, { ...combinedResult, aggregateStats });
    const userContent = prompt.messages[1].content;
    const goalGapsIdx = userContent.indexOf('"goalGaps"');
    const perQueueIdx = userContent.indexOf('"perQueue"');
    expect(goalGapsIdx).toBeGreaterThan(-1);
    expect(perQueueIdx).toBeGreaterThan(-1);
    expect(goalGapsIdx).toBeLessThan(perQueueIdx);
  });
});

describe("ADR-016 plan awareness — extractScheduleDigest and buildPlanRefinementPrompt", () => {
  const adr016Model = {
    name: "Timetable Clinic",
    entityTypes: [{ id: "et-nurse", name: "Nurse", role: "server" }],
    queues: [{ id: "q-main", name: "Main" }],
    bEvents: [
      {
        id: "be-arrivals",
        name: "Patient Arrivals",
        schedules: [
          { scheduleRef: "uuid-sched-001", rows: [] },
        ],
      },
    ],
  };

  it("buildPlanRefinementPrompt payload includes ADR-016 arrivalTimetable entry in scheduleDigest", () => {
    const prompt = buildPlanRefinementPrompt(adr016Model, {}, {});
    const payload = JSON.parse(prompt.messages[1].content);
    const timetableEntry = payload.scheduleDigest.find(e => e.type === "arrivalTimetable");
    expect(timetableEntry).toBeDefined();
    expect(timetableEntry.scheduleRef).toBe("uuid-sched-001");
    expect(timetableEntry.eventName).toBe("Patient Arrivals");
  });

  it("buildPlanRefinementPrompt system prompt mentions arrivalTimetable and timing adjustments", () => {
    const prompt = buildPlanRefinementPrompt(adr016Model, {}, {});
    const system = prompt.messages[0].content;
    expect(system).toMatch(/arrivalTimetable/i);
    expect(system).toMatch(/timing adjustments/i);
  });

  it("extractScheduleDigest returns empty array when model has no schedules or bEvents", () => {
    const prompt = buildPlanRefinementPrompt({ name: "Empty" }, {}, {});
    const payload = JSON.parse(prompt.messages[1].content);
    expect(payload.scheduleDigest).toEqual([]);
  });

  it("extractScheduleDigest skips bEvent schedules without a scheduleRef", () => {
    const modelNoRef = {
      bEvents: [
        { id: "be-1", name: "Arrivals", schedules: [{ rows: [{ time: 0, count: 5 }] }] },
      ],
    };
    const prompt = buildPlanRefinementPrompt(modelNoRef, {}, {});
    const payload = JSON.parse(prompt.messages[1].content);
    const timetableEntries = payload.scheduleDigest.filter(e => e.type === "arrivalTimetable");
    expect(timetableEntries).toHaveLength(0);
  });
});

describe("correctUtilisationFigures / buildUtilisationMap", () => {
  it("buildUtilisationMap maps resource name to utilisation percent, skipping nulls", () => {
    const map = buildUtilisationMap([
      { name: "DNO Field Crew", utilisation: 66 },
      { name: "Heat Pump Installer", utilisation: null },
      { name: "DNO Officer", utilisation: 70 },
    ]);
    expect(map).toEqual({ "DNO Field Crew": 66, "DNO Officer": 70 });
  });

  it("correctUtilisationFigures overwrites a fabricated current-state percentage with the verified value", () => {
    const text = "DNO Field Crew utilisation reaches 91.2%, well above target.";
    const corrected = correctUtilisationFigures(text, { "DNO Field Crew": 66 });
    expect(corrected).toBe("DNO Field Crew utilisation reaches 66%, well above target.");
  });

  it("correctUtilisationFigures leaves text alone when the resource name isn't mentioned", () => {
    const text = "Heat Pump Installer utilisation is 24%.";
    const corrected = correctUtilisationFigures(text, { "DNO Field Crew": 66 });
    expect(corrected).toBe(text);
  });

  it("correctUtilisationFigures handles multiple resources in the same string independently", () => {
    const text = "DNO Field Crew utilisation = 91.2%; DNO Officer utilisation is 76.5%.";
    const corrected = correctUtilisationFigures(text, { "DNO Field Crew": 66, "DNO Officer": 70 });
    expect(corrected).toBe("DNO Field Crew utilisation = 66%; DNO Officer utilisation is 70%.");
  });

  it("correctUtilisationFigures returns non-string input unchanged", () => {
    expect(correctUtilisationFigures(null, { X: 1 })).toBe(null);
    expect(correctUtilisationFigures(undefined, { X: 1 })).toBe(undefined);
  });
});



describe("Phase 3 — Study proposal prompts", () => {
  const sweepableParams = [
    { type: "entityTypeCount", targetId: "server-nurse", label: "Number of Nurse", description: "How many Nurse servers are available", currentValue: 2, path: "entityTypes.server-nurse.count" },
  ];

  describe("buildProposeStudyPrompt", () => {
    const diagnosisResult = {
      findings: [{ severity: "CRITICAL", title: "Nurse queue never drains", explanation: "Arrivals exceed capacity.", affectedNodeId: "server-nurse", affectedNodeName: "Nurse", suggestedFix: "Add a nurse" }],
      overallAssessment: "The clinic is under-resourced.",
    };

    it("returns a propose_study request carrying the diagnosis and sweepable params", () => {
      const prompt = buildProposeStudyPrompt(diagnosisResult, sweepableParams);
      expect(prompt.kind).toBe("propose_study");
      expect(prompt.messages).toHaveLength(2);
      const userPayload = JSON.parse(prompt.messages[1].content);
      expect(userPayload.diagnosis).toEqual(diagnosisResult);
      expect(userPayload.sweepableParams).toEqual([
        { type: "entityTypeCount", targetId: "server-nurse", label: "Number of Nurse", description: "How many Nurse servers are available", currentValue: 2 },
      ]);
    });

    it("restricts the objective instruction to summary metric fields and excludes planType sequential", () => {
      const prompt = buildProposeStudyPrompt(diagnosisResult, sweepableParams);
      const system = prompt.messages[0].content;
      expect(system).toMatch(/avgWait/);
      expect(system).toMatch(/never "sequential" here/);
    });
  });

  describe("buildProposeNextStudyPrompt", () => {
    const study = {
      name: "Nurse count vs wait",
      planType: "sampled",
      parameters: [{ type: "entityTypeCount", targetId: "server-nurse", range: { min: 1, max: 6, step: 1 } }],
      objective: { metricRef: { kind: "summary", field: "avgWait" }, direction: "min" },
      goals: [],
    };
    const points = [
      { params: [{ path: "entityTypes.server-nurse.count", value: 4 }], metrics: { "summary.avgWait": { mean: 3.1, ci95Low: 2.8, ci95High: 3.4, min: null, max: null } }, feasible: true },
    ];
    const sensitivity = { method: "pearson-correlation", ranking: [{ path: "entityTypes.server-nurse.count", score: 0.82 }] };

    it("returns a propose_next_study request carrying the previous study, points, and sensitivity ranking", () => {
      const prompt = buildProposeNextStudyPrompt(study, points, sensitivity, sweepableParams);
      expect(prompt.kind).toBe("propose_next_study");
      const userPayload = JSON.parse(prompt.messages[1].content);
      expect(userPayload.previousStudy.name).toBe("Nurse count vs wait");
      expect(userPayload.points).toEqual([{ params: points[0].params, metrics: points[0].metrics, feasible: true }]);
      expect(userPayload.sensitivity).toEqual(sensitivity);
    });

    it("asks for a rationale field in its schema instruction", () => {
      const prompt = buildProposeNextStudyPrompt(study, points, sensitivity, sweepableParams);
      expect(prompt.messages[0].content).toMatch(/"rationale"/);
    });
  });
});

describe("container levels over time in AI prompts", () => {
  const containerModel = { containerTypes: [{ id: "ct_products", capacity: "200", initialLevel: "100" }] };
  const results = {
    summary: { containerLevels: { ct_products: { min: 0, avg: 40, max: 100, final: 40 } } },
    timeSeries: [
      { t: 0, byContainer: { ct_products: 100 } },
      { t: 20, byContainer: { ct_products: 0 } },
      { t: 40, byContainer: { ct_products: 40 } },
      { t: 100, byContainer: { ct_products: 40 } },
    ],
  };

  it("buildKpis attaches an overTime digest and the interpretation note", () => {
    const kpis = buildKpisForContainers(containerModel, results);
    const ct = kpis.containerLevels.ct_products;
    expect(ct.min).toBe(0);
    expect(ct.capacity).toBe("200");
    expect(ct.overTime.trough).toEqual({ level: 0, t: 20 });
    expect(ct.overTime.firstEmptyAt).toBe(20);
    expect(ct.overTime.pctTimeEmpty).toBe(20);
    expect(ct.overTime.profile.length).toBeGreaterThan(0);
    expect(kpis.containerLevelsNote).toBe(CONTAINER_OVER_TIME_NOTE);
  });

  it("buildKpis has no overTime or note without a time series", () => {
    const kpis = buildKpisForContainers(containerModel, { summary: results.summary });
    expect(kpis.containerLevels.ct_products.overTime).toBeUndefined();
    expect(kpis.containerLevelsNote).toBeUndefined();
  });

  it("report recommendations payload carries the digest too", () => {
    const prompt = buildReportRecommendationsPrompt(containerModel, results);
    const text = JSON.stringify(prompt);
    expect(text).toContain("overTime");
    expect(text).toContain("pctTimeEmpty");
  });
});
