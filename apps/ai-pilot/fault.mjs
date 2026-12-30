export class Fault extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
