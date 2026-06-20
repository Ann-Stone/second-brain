# Multi-Domain Memory Architecture Specification

## Overview

This document defines the multi-domain organizational memory architecture for the local-first Second Brain system.

The system is NOT designed as a single globally connected knowledge graph.

Instead, it follows:

```text
Global Activity Memory
    ↓
Domain Router
    ↓
Domain-local Knowledge Graph
    ↓
Knowledge Pages
    ↓
Evidence
```

This architecture is intended to:

- Reduce graph pollution
- Reduce retrieval noise
- Improve retrieval precision
- Preserve domain boundaries
- Maintain operational memory across domains
- Support scalable long-term knowledge evolution

---

# Core Design Philosophy

The system separates:

```text
Global operational memory
≠
Domain knowledge graph
```

The system should remember:

- what the user worked on recently
- what problems were discussed
- which domains were active
- which problems remain unresolved

Without requiring:

- all knowledge to be globally connected
- all embeddings to exist in a single vector space
- all repositories to be part of one universal graph

---

# Architecture Layers

## Layer 1 — Global Activity Memory

Purpose:

Track operational history and working context.

This layer stores:

- recent user activity
- recent questions
- unresolved issues
- active domains
- session context
- interaction summaries

This layer is NOT a knowledge graph.

It functions as:

```text
activity timeline
session memory
work history
```

---

# Interaction Event Specification

Recommended structure:

```yaml
interaction_event:
  timestamp:
  domain:
  source:
  query:
  result_refs:
  unresolved:
  related_entities:
```

Example:

```yaml
timestamp: 2026-05-07T12:00:00

domain: tenant-a

source: telegram

query: Safari OTP cannot autofill

result_refs:
  - TS-safari-otp-autofill

unresolved: true

related_entities:
  - safari
  - otp
  - auth-flow
```

---

# Responsibilities of Global Activity Memory

The system should be able to answer:

- What was recently discussed?
- Which domain was recently active?
- Which issues remain unresolved?
- Which knowledge pages were recently referenced?
- Which operational topics are recurring?

This layer should NOT attempt:

- global semantic graph construction
- cross-domain automatic linking
- universal embedding retrieval

---

## Layer 2 — Domain Layer

Domains are isolated knowledge boundaries.

Examples:

```text
domains/
├── tenant-a/
├── infra/
├── finance/
├── personal/
└── research/
```

Each domain owns its own:

```text
knowledge/
index/
graph/
embeddings/
metadata/
```

---

# Domain Isolation Principles

Domains should:

- minimize unrelated retrieval
- reduce hallucination risk
- avoid graph contamination
- isolate operational vocabulary
- support independent evolution

The system should prefer:

```text
small domain-local graphs
```

Instead of:

```text
one giant global graph
```

---

# Query Routing

Before retrieval, the system should classify:

- domain
- problem type
- operational context

Example:

```text
TG user question
→ classify domain
→ search only inside tenant-a
```

Instead of:

```text
search entire global vector space
```

---

## Layer 3 — Domain-local Knowledge Graph

Within each domain, repositories and systems may have strong relationships.

Example:

```text
Tenant A
├── repo abc
├── repo def
└── shared repo d
```

This layer SHOULD support:

- dependency relationships
- shared APIs
- module relationships
- service interactions
- architectural topology

---

# Human-defined Relationship Model

The architecture should prioritize:

```text
human-defined relationships
```

Over:

```text
automatically inferred global relationships
```

Reason:

Humans understand architectural intent better than automated inference.

---

# Domain Manifest

Each domain should contain:

```text
domain_manifest.yaml
```

This file defines:

- repositories
- shared modules
- service dependencies
- architectural topology
- important documents
- query entrypoints
- operational boundaries

---

# Example Domain Manifest

```yaml
domain: tenant-a

repos:
  - web-admin
  - web-member
  - api-gateway
  - shared-sdk

relationships:
  - from: web-admin
    to: shared-sdk
    type: depends_on

  - from: web-member
    to: shared-sdk
    type: depends_on

  - from: api-gateway
    to: shared-sdk
    type: consumes_api

entrypoints:
  - web-admin/src/router
  - api-gateway/src/modules

important_docs:
  - docs/auth-flow.md
  - docs/payment-flow.md
```

---

# Benefits of Domain Manifest

The manifest helps the system:

- understand repository boundaries
- understand shared layers
- prioritize important files
- improve retrieval quality
- reduce irrelevant search scope
- preserve architectural intent

This is often more reliable than fully automatic graph inference.

---

# Knowledge Page Integration

Knowledge pages should include:

```yaml
domain:
```

Example:

```yaml
domain: tenant-a
```

This allows:

- domain routing
- scoped retrieval
- isolated embeddings
- domain-local relationship management

---

# Recommended System Layout

```text
second-brain/
├── activity/
├── domains/
│   ├── tenant-a/
│   │   ├── domain_manifest.yaml
│   │   ├── knowledge/
│   │   ├── graph/
│   │   ├── index/
│   │   └── metadata/
│   │
│   ├── infra/
│   └── finance/
│
├── global/
│   ├── sessions/
│   ├── timelines/
│   └── unresolved/
│
└── runtime/
```

---

# Cross-domain Relationships

Cross-domain relationships should remain:

```text
weak
explicit
minimal
```

The system should avoid:

```text
everything related_to everything
```

Because this causes:

- graph pollution
- retrieval instability
- semantic drift
- hallucination amplification

---

# Recommended Cross-domain Relationship Types

Only establish cross-domain relationships when:

- repositories directly integrate
- services communicate
- infrastructure is shared
- operational ownership overlaps
- explicit dependency exists

---

# Operational Memory vs Knowledge Memory

The system distinguishes:

## Operational Memory

Examples:

- what happened recently
- ongoing troubleshooting
- unresolved issues
- recent conversations
- active work sessions

This is:

```text
time-oriented
```

---

## Knowledge Memory

Examples:

- architectural decisions
- system flows
- troubleshooting knowledge
- APIs
- operational procedures

This is:

```text
structure-oriented
```

---

# Key Principle

Not all knowledge should be globally connected.

The recommended model is:

```text
weak cross-domain relationships
+
strong domain-local relationships
```

This architecture is:

- more scalable
- easier to maintain
- more retrieval-stable
- less hallucination-prone
- closer to real organizational memory

---

# Final Philosophy

This system should not be treated as:

```text
A universal graph of everything
```

Instead, it should behave like:

```text
A multi-domain organizational memory operating system
```

Where:

- domains evolve independently
- operational history is preserved globally
- architectural intent is human-defined
- knowledge remains traceable and versioned

