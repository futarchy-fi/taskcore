# .fleet/

This directory stores attempt evidence, reviews, and outcomes for the harness measurement system.

## Purpose

The harness measurement system tracks task execution across the fleet. Each attempt at a task generates structured evidence that is stored here for later analysis and review.

## Contents

- **Attempt evidence** — Raw artifacts from task execution attempts (logs, diffs, metrics)
- **Reviews** — Evaluation results and quality assessments of completed attempts
- **Outcomes** — Final disposition records (pass/fail, scores, reviewer notes)

## Usage

Files in this directory are managed by the harness system. Do not manually edit or remove files unless you understand the downstream impact on measurement pipelines.
