SonarQube Cloud reports one open issue on main after the night-loop commit:

typescript:S3516  src/workflow/night.ts:503  "Refactor this function to not always return the same value."

Fix the function at that line so it does not always return the same value: if the return value carries no information, make it return void (or Promise<void>) and update its callers; if it should vary, make it return the real result. Keep behaviour and logs identical. Do not add a NOSONAR comment and do not change any Sonar setting.

Run npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox). I run the Linux suite. Do not commit. Keep the other SonarQube rules passing (S4036, S2871, S5852, no duplicated blocks).
