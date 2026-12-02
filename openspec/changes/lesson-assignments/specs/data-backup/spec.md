## ADDED Requirements

### Requirement: Lesson assignment data is backed up
`lesson_assignment_documents`, mid-lesson assignment payloads and `lesson_assignment_progress` (entry states and mid-lesson answers) SHALL be in the per-feature data inventory and the nightly encrypted Postgres dump, and SHALL follow the Lesson test data rules: restore drill coverage; documents and payloads kept and deleted with their Lesson; entry states and answers in account export, kept for the life of the account and erased within 30 days of account deletion. They MUST NOT be stored in object storage with the Slide bundle. Device caches of the redacted document are disposable.

#### Scenario: Restore drill
- **WHEN** the restore drill restores a Lesson with mid entries and a Learner's progress
- **THEN** the document version, entry states and answers match the dump and the anchors resolve to the restored Slide manifest

#### Scenario: Account erased
- **WHEN** a Learner's account is erased
- **THEN** their entry states and mid-lesson answers are removed within 30 days while the Lesson's document remains for other Learners of that Lesson
