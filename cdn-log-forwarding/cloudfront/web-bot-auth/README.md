# CloudFront Web Bot Auth logging

Use this standalone CloudFront Function to capture Web Bot Auth headers for downstream agentic traffic verification. It returns every request unchanged. It does not verify signatures, change routing or caching, or require Optimize at Edge, Lambda@Edge, or an additional origin.

## Set up on a test distribution

1. Create a CloudFront Function using JavaScript runtime 2.0 and copy in [`viewer-request.js`](viewer-request.js). Test and publish the function, then associate it with the viewer-request event for the intended cache behavior. A cache behavior can have only one viewer-request function. If you also use Optimize at Edge, [enable logging in the routing sample](../../../optimize-at-edge/README.md#optional-capture-web-bot-auth-headers) instead.
2. Add `viewer-request-log-data` to the [standard logging (v2) delivery](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/standard-logging.html). If you need to recreate the delivery to change the field list, preserve all existing fields and settings, including the S3 destination, prefix, and output format.
3. Send signed and unsigned requests. Verify that both follow the existing routing and that new logs arrive in the same location and format. The signed request should carry a decodable `wba1.` record in `viewer-request-log-data`; the unsigned request should have no custom data.

> **Existing `cf.logCustomData()` calls:** CloudFront keeps one custom log value per request. If your viewer-request function already calls `cf.logCustomData()`, a second call can overwrite it (or be overwritten, depending on which runs last). Combine both values into a single payload, keep it within the 800-byte limit after URL encoding, and confirm your log parser can read it.

## Payload format

The payload is `wba1.` followed by unpadded base64url-encoded UTF-8 JSON. Its `a`, `i`, and `s` keys contain `Signature-Agent`, `Signature-Input`, and `Signature`, respectively. Repeated field lines are joined in order with `, ` so the consumer can parse the full value. The function does not validate signatures or resolve conflicting signature labels. Incomplete header sets and payloads exceeding CloudFront's [800-byte URL-encoded limit](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/general-helper-methods.html#log-custom-data-method) are omitted, not truncated.

To decode the `viewer-request-log-data` value in Node.js:

```js
function decodeWebBotAuth(value) {
    if (typeof value !== 'string' || !/^wba1\.[A-Za-z0-9_-]+$/.test(value)) {
        throw new Error('Expected wba1 Web Bot Auth log data');
    }
    return JSON.parse(Buffer.from(value.slice(5), 'base64url').toString('utf8'));
}
```

Decoding does not verify the headers. Base64url is not encryption: restrict access to the logs and limit retention.
