// errors the screens can show as they are, the backend already sends plain-language messages
export class ApiError extends Error {
    constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields || null; // { 'alerts.follow.message': '...' } from a 400
  }
}