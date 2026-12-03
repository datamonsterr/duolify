## ADDED Requirements

### Requirement: Socratic hint ladder and answer guard
When a Tutor chat turn relates to a test or retry question the Learner has not yet answered correctly, the tutor SHALL give a nudge, then a guiding sub-question, then a worked step. Review questions SHALL use the same guard when Review sessions are introduced. The tutor MUST NOT state the correct choice. The Engine SHALL buffer each reply and check it deterministically for the normalized correct choice text. On a match it SHALL regenerate at most once within the existing quote and use a checked hint template if the retry is unavailable or repeats the match.

#### Scenario: Learner asks for the answer
- **WHEN** a Learner asks "what is the answer to question 2?" during the test
- **THEN** the reply is a hint and does not contain the correct choice text

### Requirement: Teach it back
After a Lesson, the client SHALL offer an optional "Teach it back" mode. The Course Character, or the default guide, plays a confused novice and asks at most 2 follow-up questions about the Learner's explanation. A grader summary then lists the key points covered and missed. The mode is platform-paid, at most once per Lesson, and never gates progress. Persona data stays style-only under the existing persona boundary.

#### Scenario: Missing key point
- **WHEN** the Learner's explanation omits one of the Lesson key points
- **THEN** the summary names that point and links to its Slide
