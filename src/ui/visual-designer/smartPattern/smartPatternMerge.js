// Smart pattern: lay a proposed model over the user's model.
//
// The proposal replaces the parts of the model the AI is allowed to build (staff and customer
// types, queues, events, model data, skills, containers, distances, and the start date and time
// unit that shifts need). Everything that belongs to the person stays as it is: name, description,
// sections, evidence, goals, stakeholder settings and the canvas layout.

import { mergeAiRegisters } from "../../../model/aiRegisters.js";

const takeArray = (proposed, current) => (Array.isArray(proposed) ? proposed : (current || []));

export function mergeSmartProposal(current = {}, proposal = {}) {
  return {
    ...current,
    entityTypes: takeArray(proposal.entityTypes, current.entityTypes),
    stateVariables: takeArray(proposal.stateVariables, current.stateVariables),
    bEvents: takeArray(proposal.bEvents, current.bEvents),
    cEvents: takeArray(proposal.cEvents, current.cEvents),
    queues: takeArray(proposal.queues, current.queues),
    skills: takeArray(proposal.skills, current.skills),
    containerTypes: takeArray(proposal.containerTypes, current.containerTypes),
    distances: takeArray(proposal.distances, current.distances),
    ...(proposal.epoch ? { epoch: proposal.epoch } : {}),
    ...(proposal.timeUnit ? { timeUnit: proposal.timeUnit } : {}),
    ...mergeAiRegisters(current, proposal),
  };
}
