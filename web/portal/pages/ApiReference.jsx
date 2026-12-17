// Scalar renders the OpenAPI document and sends the test requests; it renders the AsyncAPI document of an
// event-driven api too, with nothing to send. It is bundled at a fixed version
// rather than loaded from a CDN, and its requests go through the portal proxy, which only talks to
// the hosts of this workspace's apis and never forwards the portal cookies.
import React, { useEffect, useMemo, useState } from 'react';
import { ApiReferenceReact } from '@scalar/api-reference-react';
import '@scalar/api-reference-react/style.css';
import { testProxyUrl } from '../context.jsx';

function useDark() {
  const read = () => document.documentElement.dataset.theme === 'dark';
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

// the credential of a subscription of the reader, in the scheme of the gateway its plan calls with
// (the document the portal serves declares it): the bearer of an API key, or a client id and secret
function authenticationOf(credential) {
  if (!credential?.scheme) return undefined;
  const value = credential.bearer ? { token: credential.bearer } : { username: credential.client_id, password: credential.client_secret };
  return { preferredSecurityScheme: credential.scheme, securitySchemes: { [credential.scheme]: value } };
}

// `testKey`: tried with the test key of the api, which the proxy adds — Scalar never holds it
export default function ApiReference({ spec, credential, testKey = false }) {
  const dark = useDark();
  const configuration = useMemo(
    () => ({
      content: spec,
      authentication: authenticationOf(credential),
      proxyUrl: testKey ? `${testProxyUrl}?with=test-key` : testProxyUrl,
      hideClientButton: true,
      hideDarkModeToggle: true,
      forceDarkModeState: dark ? 'dark' : 'light',
      darkMode: dark,
      // no third-party font nor telemetry at runtime
      withDefaultFonts: false,
      telemetry: false,
      // no hosted AI agent: the portal never sends the spec to a third party
      agent: { disabled: true },
      showDeveloperTools: 'never',
      layout: 'modern',
      hideModels: false,
      defaultOpenAllTags: true,
      customCss: `.scalar-app { --scalar-font: var(--font); --scalar-font-code: var(--mono); }`,
    }),
    [spec, dark, credential, testKey]
  );
  // Scalar reads its dark mode when it mounts only: the theme switched, it is mounted again
  return (
    <div className="pt-scalar card">
      <ApiReferenceReact key={dark ? 'dark' : 'light'} configuration={configuration} />
    </div>
  );
}
