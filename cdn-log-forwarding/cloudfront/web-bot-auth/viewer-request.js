/*
Copyright 2026 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/
import cf from 'cloudfront';

var MAX_CUSTOM_LOG_BYTES = 800;

function readSignatureHeader(header) {
    if (!header) {
        return null;
    }

    // CloudFront repeats the first value in .value when .multiValue is present.
    // Combine Structured Field Dictionary lines in order without parsing them.
    var values = header.multiValue || [header];

    var combined = '';
    for (var index = 0; index < values.length; index += 1) {
        var value = values[index].value;
        if (typeof value !== 'string' || value.length > MAX_CUSTOM_LOG_BYTES || !value.trim()) {
            return null;
        }
        combined += (index === 0 ? '' : ', ') + value;
        if (combined.length > MAX_CUSTOM_LOG_BYTES) {
            return null;
        }
    }
    return combined;
}

function logWebBotAuth(headers) {
    try {
        var agent = readSignatureHeader(headers['signature-agent']);
        var input = readSignatureHeader(headers['signature-input']);
        var signature = readSignatureHeader(headers.signature);
        if (!agent || !input || !signature) {
            return;
        }

        var json = JSON.stringify({ a: agent, i: input, s: signature });
        var payload = 'wba1.' + Buffer.from(json, 'utf8').toString('base64url');
        // The prefix and unpadded base64url alphabet are URL-unreserved ASCII.
        if (payload.length > MAX_CUSTOM_LOG_BYTES) {
            return;
        }

        // CloudFront keeps one custom log value per request. If your function already
        // calls cf.logCustomData(), combine both values into one payload instead.
        cf.logCustomData(payload);
    } catch (error) {
        // A telemetry failure must not change routing or expose the header values.
        console.log('Unable to write Web Bot Auth custom access-log data');
    }
}

function handler(event) {
    logWebBotAuth(event.request.headers);
    return event.request;
}
