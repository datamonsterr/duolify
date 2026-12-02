import {
  BuilderComposer,
  BuilderLayout,
  BuilderTurn,
} from "../features/courses/builder/BuilderLayout";

// Isolated layout acceptance surface; feature owners supply real content and copy.
export function BuilderFixture({
  viewerId = "layout-test",
}: {
  viewerId?: string;
}) {
  const balance = 184;
  return (
    <BuilderLayout
      viewerId={viewerId}
      title="New course"
      onClose={() => {}}
      steps={[
        { id: "guided", label: "Guided", state: "done" },
        { id: "details", label: "Details", state: "now" },
        { id: "plan", label: "Plan & create", state: "todo" },
        { id: "refine", label: "Preview & refine", state: "todo" },
      ]}
      credits={`${balance} credits`}
      checkpointCount="2/10"
      previewCount="Draft"
      labels={{
        close: "Close and keep draft",
        steps: "Builder steps",
        sidebar: "Progress and preview",
        collapseSidebar: "Collapse side panel",
        expandSidebar: "Open side panel",
        checkpoints: "Checkpoints",
        preview: "Preview",
        openCheckpoints: "Open checkpoints",
        openPreview: "Open preview",
        sheet: "Checkpoints and preview",
        openSheet: "Open checkpoints and preview",
      }}
      checkpoints={<button>Revisit topic</button>}
      preview={<button>Play preview</button>}
      composer={
        <BuilderComposer
          answering="Answering · Details"
          textarea={
            <textarea
              aria-label="Message"
              rows={2}
              placeholder="Type an answer"
            />
          }
          microphone={<button aria-label="Voice input">Mic</button>}
          send={<button aria-label="Send">Send</button>}
        />
      }
    >
      <BuilderTurn
        author="Duolify"
        avatar="✧"
        step="Step 2 · Details"
        bubble="Let's fit it to your week."
      >
        <div>Details block</div>
      </BuilderTurn>
      <BuilderTurn
        side="user"
        author="You"
        avatar="DA"
        bubble="Four days a week."
      />
    </BuilderLayout>
  );
}
