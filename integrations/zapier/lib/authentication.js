const { api } = require("./api");

exports.authentication = {
  type: "custom",
  fields: [
    {
      key: "apiKey",
      label: "Integration Key",
      type: "password",
      required: true,
      helpText:
        "In Foxhound, open [Settings, Integrations](https://foxhoundapp.com/settings/integrations) and create an integration key.",
    },
  ],
  test: { url: api("account") },
  connectionLabel: "{{name}}",
};

exports.addKey = (request, z, bundle) => {
  if (bundle.authData.apiKey) request.headers.Authorization = `Bearer ${bundle.authData.apiKey}`;
  return request;
};

/** Foxhound's own sentence for a refusal; a bad key is Zapier's cue to ask for a new one. */
exports.explainRefusal = (response, z) => {
  if (response.status < 400 || response.skipThrowForStatus) return response;
  if (response.status === 401) {
    throw new z.errors.ExpiredAuthError("Foxhound does not know this integration key.");
  }
  if (response.status === 429) {
    const wait = Number(response.getHeader("retry-after")) || 60;
    throw new z.errors.ThrottledError("Foxhound is receiving too many requests.", wait);
  }
  let message = "Foxhound could not answer.";
  try {
    message = JSON.parse(response.content).error || message;
  } catch {
    // Not JSON: an error page.
  }
  throw new z.errors.Error(message, "FoxhoundError", response.status);
};
