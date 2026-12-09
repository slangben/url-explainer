import Workspace from "./components/Workspace";
import Pageview from "./components/Pageview";

// Google takes the site name it shows in results from WebSite structured data,
// which it only reads on the home page:
// https://developers.google.com/search/docs/appearance/site-names
const STRUCTURED_DATA = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "URL Explainer",
  alternateName: "url-explainer.com",
  url: "https://url-explainer.com/",
});

export default function Home() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA }} />
      <Pageview path="/" />
      <Workspace />
    </>
  );
}
