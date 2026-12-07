## ADDED Requirements

### Requirement: Scoped Steering agent
The Steering agent SHALL use the same Studio tools as the Studio agent with a scope filter. It MUST be able to change only Lessons not yet generated or unlocked, and the remaining outline only on request. Learner text MUST reach it as data inside a delimited section under the `course-steering` screening and prompt-boundary rules.

#### Scenario: Past lesson untouched
- **WHEN** the Steering agent proposes an op on a Lesson the Learner has played
- **THEN** the API refuses the op and the proposal omits it

#### Scenario: Injection in instruction
- **WHEN** an instruction tries to change tool scope or ask for prompt contents
- **THEN** screening rejects it before any tool call, per `course-steering`

### Requirement: Diff preview and accept
Steering output SHALL be an op batch held as a proposal. The client MUST show a before and after diff of affected scenes; nothing changes until the Learner accepts. Accept appends the batch and rebuilds affected Lessons, priced like generation under the Pricing config and quote rules; decline discards the proposal.

#### Scenario: More examples in Go
- **WHEN** a Learner steers "more examples in Go" with Lessons 1 to 3 played
- **THEN** the diff shows changes only in Lessons 4 and later, and accept rebuilds only those

#### Scenario: Decline
- **WHEN** the Learner declines the diff
- **THEN** no op is appended and no Credits are charged

#### Scenario: Insufficient Credits
- **WHEN** the Learner accepts without enough Credits
- **THEN** the accept is refused before reserve and the proposal stays open until it expires

### Requirement: Steering during an active build
A Learner MAY steer while the Studio agent is still building. The Steering agent SHALL compute its proposal against a snapshot of the op log at a stated sequence number and MUST limit it to Lessons the build has not started or queued. Accepting MUST queue the rebuild of affected Lessons behind the running build, and MUST NOT interleave ops into a Lesson that is being built.

#### Scenario: Steer while Lesson 4 builds
- **WHEN** a Learner steers during the build of Lesson 4 of 8
- **THEN** the proposal touches only Lessons 5 to 8 against the snapshot sequence number, and Lesson 4 completes unchanged

#### Scenario: Accept during build
- **WHEN** the Learner accepts while the build is running
- **THEN** the affected Lessons are rebuilt after the running build reaches them or finishes, with no double rebuild

#### Scenario: Stale snapshot
- **WHEN** the build starts an affected Lesson before accept
- **THEN** the proposal drops that Lesson and tells the Learner

### Requirement: Steering keeps one history
Steering ops SHALL be appended to the same op log as generation ops with the actor `steering`, so diff, undo and audit cover both. A rebuilt Lesson MUST pass the same validator before it replaces the old one.

#### Scenario: Rebuilt lesson fails checks
- **WHEN** a rebuilt Lesson fails blockers after retries
- **THEN** the old unplayed Lesson stays and the Learner sees a rebuild failure with Credits released

### Requirement: Steering acceptance e2e
The e2e test "more examples in Go changes next lessons only" SHALL pass in CI, and the share of steering proposals accepted after preview MUST be reported.

#### Scenario: End to end
- **WHEN** the e2e test steers, previews and accepts
- **THEN** earlier Lessons are byte-identical and later Lessons contain Go examples

### Requirement: Studio steering analytics events
The API SHALL send `studio_steer_proposed` (`course_id`, `lessons_changed`, `ops_count`), `studio_steer_accepted`, `studio_steer_declined` and `studio_steer_rebuild_completed` (`lessons_rebuilt`, `fallback_count`), never instruction text.

#### Scenario: Accepted
- **WHEN** a Learner accepts a proposal
- **THEN** PostHog receives `studio_steer_accepted` with counts and no text

### Requirement: Studio steering data backup and retention
Proposals SHALL be stored in Postgres for 7 days unless accepted, join the nightly backup and erasure while stored, and be purged after expiry. Accepted ops follow the op log rules.

#### Scenario: Proposal expires
- **WHEN** a proposal is older than 7 days
- **THEN** it is purged and the Learner can steer again

### Requirement: Studio steering model testing and reliability
The Golden set SHALL include `studio_steer` cases for adherence to the instruction, scope (no past Lesson change) and injection resistance. Scope violations MUST fail as critical. A steering model timeout MUST leave the Course unchanged and show a retry.

#### Scenario: Scope violation in eval
- **WHEN** an eval case proposes an op on a played Lesson
- **THEN** the case fails as critical

#### Scenario: Steering times out
- **WHEN** the Steering agent times out
- **THEN** no proposal exists, no Credits are reserved and the Learner can retry
