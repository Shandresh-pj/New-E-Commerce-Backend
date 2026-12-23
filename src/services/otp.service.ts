import crypto from "crypto";

export class OtpService {

  static generate() {
    return crypto.randomInt(100000, 1000000).toString();
  }

}