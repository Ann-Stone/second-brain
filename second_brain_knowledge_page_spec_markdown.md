# Second Brain Knowledge Page Specification

## Overview

This document defines the specification for the knowledge layer used in the local-first Second Brain system.

The goal of the system is not only retrieval, but long-term:

- Knowledge evolution
- Traceability
- Incremental updates
- Relationship management
- Historical preservation
- Staleness detection

The knowledge layer should function as an organizational memory system rather than a simple RAG document store.

---

# Core Principles

Each knowledge page must answer:

- What is this?
- Where did it come from?
- Which versions/environments does it apply to?
- Is it still valid?
- What knowledge does it relate to?
- Did it replace previous knowledge?

The system must preserve:

- Original evidence
- Historical context
- Decision rationale
- Knowledge lineage
- Source traceability

---

# Knowledge Layer Architecture

The knowledge layer is composed of:

```text
content
+ metadata
+ provenance
+ relationships
+ lifecycle
```

A knowledge page is NOT just a markdown note.

It is a structured knowledge object.

---

# Knowledge Categories

## 1. Topic Page

Represents conceptual or architectural knowledge.

Examples:

- Vue Multi Tenant Architecture
- Payment Retry Flow
- TG Bot Intake Pipeline
- Authentication Flow

---

## 2. Entity Page

Represents system entities.

Examples:

- Repo
- Service
- Tenant
- API
- Database Table
- External Vendor

---

## 3. Decision Page

ADR-like documentation.

Captures:

- Why a decision was made
- Why alternatives were rejected
- Constraints
- Future replacement conditions

Examples:

- Why JWT rotation was adopted
- Why docker-compose was not used
- Why tenant isolation uses env injection

---

## 4. Troubleshooting Page

Problem-oriented operational knowledge.

Examples:

- Safari OTP autofill failure
- JWT refresh race condition
- Tenant cache mismatch

---

## 5. Conversation Insight

Insights extracted from:

- Telegram
- Slack
- AI conversations
- Meetings
- Brainstorming

Important:

Conversation-derived knowledge MUST default to lower confidence.

---

# Recommended Directory Structure

```text
knowledge/
├── topics/
├── entities/
├── decisions/
├── troubleshooting/
├── conversations/
└── indexes/
```

---

# Metadata Specification

Every knowledge page MUST contain frontmatter metadata.

Recommended format:

```yaml
---
id:
type:
title:
status:
created_at:
updated_at:
last_verified_at:
confidence:
owner:
tags:
kol:              # non-code: the primary thought-leader this page attributes to (optional)
author:           # non-code: alias for kol when the source is not a named KOL (optional)
repo_refs:
branch_refs:
commit_refs:
source_refs:
sources:          # non-code: per-claim attribution [{kol, ref, sha256, said_at}] (optional)
related_pages:
supersedes:
superseded_by:
contradicts:
supports:
applicable_versions:
environment:
visibility:
---
```

---

# Metadata Field Definitions

## id

Globally unique identifier.

Examples:

```text
DEC-2026-001
TOPIC-auth-jwt-rotation
TS-safari-otp-autofill
```

Do NOT rely solely on filenames.

---

## type

Allowed values:

```text
topic
entity
decision
troubleshooting
conversation
faq
```

---

## title

Human-readable title.

---

## status

Knowledge lifecycle state.

Recommended values:

```text
draft
active
tentative
stale
superseded
deprecated
archived
```

---

## confidence

Confidence level of the knowledge.

Recommended values:

```text
low
medium
high
verified
```

---

## created_at

Creation timestamp.

---

## updated_at

Last modified timestamp.

---

## last_verified_at

Last validation timestamp.

Validation may occur through:

- Human review
- Code verification
- Updated documentation
- Successful operational validation

---

## owner

Responsible person or team.

---

## tags

Categorization tags.

---

## repo_refs

Associated repositories.

Example:

```yaml
repo_refs:
  - monorepo-web
  - auth-service
```

---

## branch_refs

Associated branches.

Example:

```yaml
branch_refs:
  - dev
  - release/2026-q2
```

---

## commit_refs

Critical for preventing knowledge drift.

Example:

```yaml
commit_refs:
  - abc123
  - def456
```

Knowledge should be anchored to commits rather than branches alone.

---

## source_refs

Original evidence references.

Example:

```yaml
source_refs:
  - type: repo_file
    path: apps/auth/src/jwt.ts

  - type: issue
    id: ISSUE-123

  - type: conversation
    id: TG-2026-05-01-001

  - type: screenshot
    id: IMG-8821
```

This field is one of the most important parts of the system.

Every major conclusion should be traceable back to evidence.

---

## kol / author (non-code attribution)

For non-code knowledge (KOL / knowledge-type notes), `kol` names the primary thought-leader the
page attributes to; `author` is the alias when the source is not a named KOL. The knowledge-TYPE
is the page's `domain` (e.g. `stocks`, `futures`); the KOL is an `ENT-<kol>` entity page that this
page links via `[[ENT-<kol>]]`. See AGENTS.md §6.

```yaml
domain: stocks
kol: izaax
```

---

## sources (per-claim attribution)

Non-code provenance, so an answer can say "`<KOL>` said X" and list ALL sources before
synthesizing. Each entry attributes a claim to a KOL + the source file (by hash) + when it was
said. Pair it with a `# Sources` body section that spells out each claim.

```yaml
sources:
  - kol: izaax
    ref: lectures/2026-03-15-izaax-live.md
    sha256: 9f2c…
    said_at: 2026-03-15
```

When a new note overlaps an existing topic page, prefer ADDING a source here over creating a
near-duplicate page.

---

## related_pages

Links to related knowledge pages.

Example:

```yaml
related_pages:
  - TOPIC-auth-flow
  - DEC-2026-002
```

---

## supersedes

Knowledge pages replaced by this page.

Example:

```yaml
supersedes:
  - DEC-2025-011
```

---

## superseded_by

Knowledge page that replaces this page.

---

## contradicts

Knowledge that conflicts with this page.

Conflicting knowledge should be preserved and explicitly marked rather than deleted.

---

## supports

Evidence or supporting relationships.

Example:

```yaml
supports:
  - TOPIC-payment-retry
```

---

## applicable_versions

Defines valid version ranges.

Example:

```yaml
applicable_versions:
  - ">=2.1.0"
  - "<3.0.0"
```

Prevents old knowledge from contaminating newer system versions.

---

## environment

Operational environments.

Example:

```yaml
environment:
  - staging
  - production
  - tenant-a
```

---

## visibility

Access control level.

Recommended values:

```text
private
internal
public
restricted
```

Useful for future TG bot exposure.

---

# Knowledge Page Content Structure

Recommended markdown structure:

```markdown
# Summary

One-paragraph summary.

# Problem

What problem does this knowledge solve?

# Context

Background information.

# Decision / Explanation

Main content.

# Evidence

References:

- commits
- issues
- screenshots
- logs
- docs

# Tradeoffs

Limitations and downsides.

# Failure Cases

Cases where this knowledge does not apply.

# Related

Related knowledge pages.
```

---

# Knowledge Confidence Model

Not all knowledge should have equal authority.

Recommended trust layers:

## Level 1 — Raw Evidence

Examples:

- commit
- screenshot
- log
- issue

Should NOT directly answer users.

---

## Level 2 — Working Notes

Temporary organization.

May be incomplete or speculative.

---

## Level 3 — Reviewed Knowledge

Validated and reviewed.

Can be used as a primary answer source.

---

## Level 4 — Canonical Knowledge

Official knowledge.

Examples:

- ADR
- System design
- SOP
- FAQ

TG bot should prioritize this layer.

---

# Knowledge Staleness Management

Knowledge must evolve over time.

The system should support automated stale detection.

## Automatic Stale Conditions

### A. Related File Changed

If:

```text
repo file changed
AND
knowledge linked to file
```

Then:

```text
status = needs_review
```

---

### B. Long Time Without Verification

Example:

```text
180 days without verification
```

Then confidence should decrease.

---

### C. Superseded by New Knowledge

Example:

```yaml
status: superseded
superseded_by:
  - DEC-2026-011
```

---

# Conversation Knowledge Rules

Conversation-derived knowledge requires special handling.

## Default State

Conversation knowledge should default to:

```text
tentative
low confidence
```

Unless validated by:

- code
- documentation
- human confirmation
- operational evidence

It should NOT automatically become canonical knowledge.

---

# Relationship Graph

The system should evolve toward a knowledge graph.

Example:

```text
Auth Flow
↔ JWT Rotation
↔ Safari Cookie Policy
↔ Tenant Session Cache
↔ Login Failure Issue
↔ TG User Complaint
```

This enables:

- contextual reasoning
- historical tracing
- cross-repo understanding
- decision lineage

---

# Recommended Relationship Types

```text
related_to
supports
contradicts
caused_by
depends_on
owned_by
implemented_in
observed_in
reported_by
supersedes
```

---

# Design Philosophy

This system should NOT be treated as:

```text
A RAG chatbot
```

Instead, it should be treated as:

```text
An evolving event and organizational memory system
```

The primary value is NOT:

```text
AI answering questions
```

The primary value is:

```text
Long-term trustworthy organizational memory
```

---

# MVP Priorities

The first version should focus on:

```text
traceability
+ commit anchoring
+ versioned knowledge
+ relationship linkage
```

The MVP should NOT initially attempt:

- fully autonomous knowledge generation
- fully automated reasoning
- complete graph inference
- automatic truth validation

---

# Key Principle

The final answer is NOT the primary asset.

The true assets are:

- evidence
- version history
- relationships
- traceability
- knowledge evolution

Answers are only interfaces built on top of those foundations.