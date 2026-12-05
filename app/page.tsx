import Workspace from "./components/Workspace";
import Pageview from "./components/Pageview";

export default function Home() {
  return (
    <>
      <Pageview path="/" />
      <Workspace />
    </>
  );
}
