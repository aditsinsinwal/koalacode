/**
 * KC-003. Who can act in a room, and with which role.
 *
 * Purity: types and constant lists only.
 * Reads: nothing.
 */
import type { Id } from './ids.ts';

/** The coding agents koalacode works with. */
export const AGENT_CLIENTS = ['claude-code', 'codex'] as const;
export type AgentClient = (typeof AGENT_CLIENTS)[number];

/** Where an event came from: an agent, a person using our own tools, or the server itself. */
export const EVENT_CLIENTS = [...AGENT_CLIENTS, 'cli', 'dashboard', 'server'] as const;
export type EventClient = (typeof EVENT_CLIENTS)[number];

export type HumanPrincipal = `human:${Id}`;
export type AgentPrincipal = `agent:${AgentClient}:${Id}`;
export type SubagentPrincipal = `subagent:${AgentClient}:${Id}`;
export type SystemPrincipal = 'system';
export type Principal = HumanPrincipal | AgentPrincipal | SubagentPrincipal | SystemPrincipal;

/** Most rights first. A list for display and validation: check rights by role, not by position. */
export const ROLES = ['owner', 'operator', 'contributor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
