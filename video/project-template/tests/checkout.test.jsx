import { describe, expect, it } from "vitest";
import { submitOrder } from "../src/api/orders";

describe("submitOrder", () => {
  it("is a function", () => {
    expect(typeof submitOrder).toBe("function");
  });
});
