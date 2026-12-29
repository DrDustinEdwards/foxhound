const { dependencies, version } = require("./package.json");
const { addKey, authentication, explainRefusal } = require("./lib/authentication");
const { findCustomer } = require("./lib/find-customer");
const { triggers } = require("./lib/triggers");

module.exports = {
  version,
  platformVersion: dependencies["zapier-platform-core"],
  // What a person typed reaches Foxhound as they typed it.
  flags: { cleanInputData: false },
  authentication,
  beforeRequest: [addKey],
  afterResponse: [explainRefusal],
  triggers,
  searches: { [findCustomer.key]: findCustomer },
};
