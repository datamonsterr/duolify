import { createRoot } from "react-dom/client";
import { BuilderFixture } from "../src/test/builder-layout.fixture";
import "../../../docs/design/theme.css";

createRoot(document.getElementById("root")!).render(<BuilderFixture />);
