import { describe, expect, it } from "vitest";
import { apiErrorMessage } from "@/lib/queryClient";

describe("apiErrorMessage", () => {
  it("shows the server's message", () => {
    const error = new Error('502: {"error":"Identification failed. No credit.","code":"IDENTIFY_FAILED"}');
    expect(apiErrorMessage(error, "fallback")).toBe("Identification failed. No credit.");
  });

  it.each([new Error("502: <html>Bad gateway</html>"), new Error("Failed to fetch"), new Error("500: null"), "x"])(
    "uses the fallback for %s",
    (error) => {
      expect(apiErrorMessage(error, "fallback")).toBe("fallback");
    }
  );
});
