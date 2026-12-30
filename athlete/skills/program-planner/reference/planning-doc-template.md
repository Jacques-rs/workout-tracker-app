# Program Planning Doc — <Athlete / Block name>

*Date: <YYYY-MM-DD> · Status: DRAFT FOR REVIEW*

> Fill each section from established facts (cite the athlete profile where a fact came from it) and from the answers to any gap questions. Mark anything inferred as an assumption. Do not include exercises, sets, reps, or loads here — this doc is decisions and structure only.
>
> **`program-builder` reads this doc and not the profile.** Sections 1, 3 and 7 therefore carry durable facts forward *in full* rather than pointing at `personal-profile.md` — that is a deliberate copy into the builder's single input, not a second home for the fact. Sections 2, 4, 5, 6 and 8 are decided fresh for this block.

## 1. Athlete Snapshot
Age, bodyweight, archetype, training age, relevant strength baselines, technical proficiencies. Note the source of each fact (profile vs. newly asked).

## 2. Block Goal & Adaptations
- **Primary goal this block:**
- **Training focus:** (one focus type; from the athlete's focus menu if they have one, with its entry requirement shown as met)
- **Floor:** (the qualities held at a maintenance dose, not pushed)
- **Primary adaptation:**
- **Secondary adaptations:**
- **Target event / date (if any):**

## 3. Constraints & Non-Negotiables
- **Injury / loading constraints:** (tendinopathies, pain-monitoring status, movements to avoid or dose carefully, medical red flags)
- **Environment / footprint:** (home / commercial gym / box; shared-equipment etiquette limits)
- **Autoregulation hard stops:** (e.g. consecutive below-baseline readiness → mandatory downshift; illness signs → rest). Make these explicit if the athlete has any overreaching / illness history.

## 4. Proposed Structure
- **Training days:** (which days) · **Sessions/week:** · **Session time cap:**
- **Session roles:** what each training day prioritises.
- **Block length in weeks:** the number of weeks that will actually be **built**, including a transition week if one is needed. This is what `program-builder` passes to `--weeks` and validates every week against.
- **Consecutive loading weeks on arrival:** the number, and its source (counted from the previous block's files, or the athlete's account). **How the block opens as a result** — see "Week 1 is not week 1" in `SKILL.md`. If a transition week is needed it is authored as Week 1 and everything below is numbered from there.
- **Loading / deload rhythm**, with a one-line justification (do NOT default to 3+1 — justify from training age, goal, fatigue cost, symptoms, recovery history, events).

## 5. Conditioning & Modality Plan
Energy-system emphasis and the impact-appropriate modalities to be used (and any modalities to avoid). Keep aligned with the injury constraints and footprint.

## 6. Progression & Monitoring Framework
- **Autoregulation method:** (RPE / RIR / RPE-1, readiness metrics used).
- **Tissue / pain rules:** (the pain limits from the athlete profile, if relevant).
- **Readiness rules:** what Green / Amber / Red mean for this athlete, what a low trend triggers, and the hard stops.
- **What to log** each session to drive the next decision.

## 7. Movement Preferences & Substitutions
Disliked / enjoyed movements and equipment-driven or constraint-driven swaps to honour when the programme is built.

## 8. Prior-Block Feedback Incorporated
Bullet the relevant feedback from the last programme's notes and how this block will address each item.

## 9. Assumptions
Everything inferred rather than confirmed. The builder should treat these as provisional.

## 10. Open Questions
Anything still genuinely unresolved that the athlete should answer before or during the build. (Leave empty if none.)

## 11. Approval
- [ ] **Approved to generate.** Once ticked, run the `program-builder` skill (or say "generate the programme") to build the phase map and workbook from this plan.
