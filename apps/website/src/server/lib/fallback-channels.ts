import {
  PinpointSMSVoiceV2Client,
  SendTextMessageCommand,
  SendVoiceMessageCommand,
} from "@aws-sdk/client-pinpoint-sms-voice-v2";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { FallbackChannel } from "@pagewell/contracts";
import { env } from "../env";

/** What a person is told when a page reached their phone and nobody acknowledged it. */
export interface FallbackMessage {
  groupName: string;
  title: string;
  body: string | null;
  /** Opens the page in the site (and the app, where universal links are set up). */
  url: string;
}

/** One way to reach a person. `to` is an email address or an E.164 number. */
export interface FallbackProvider {
  channel: FallbackChannel;
  send(to: string, message: FallbackMessage): Promise<{ messageId: string | null }>;
}

/** SMS also carries the one-time code that verifies a phone number. */
export interface SmsProvider extends FallbackProvider {
  sendText(to: string, text: string): Promise<{ messageId: string | null }>;
}

/** A channel missing here is off: nothing is planned or sent for it. */
export type FallbackChannels = {
  email?: FallbackProvider;
  sms?: SmsProvider;
  voice?: FallbackProvider;
};

export interface FallbackChannelSettings {
  emailFrom?: string | undefined;
  smsOrigination?: string | undefined;
  voiceOrigination?: string | undefined;
  region: string;
  credentials?: { accessKeyId: string; secretAccessKey: string } | undefined;
}

/** Control characters would let page text start a new header or line in a message. */
function oneLine(value: string, max: number): string {
  let flat = "";
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    const control = code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
    flat += control ? " " : char;
  }
  flat = flat.replace(/ {2,}/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function renderEmail(message: FallbackMessage): { subject: string; text: string } {
  const body = message.body ? `\n${message.body.trim().slice(0, 1000)}\n` : "";
  return {
    subject: `[Pagewell] ${oneLine(message.title, 150)}`,
    text: [
      `Pagewell paged ${oneLine(message.groupName, 80)} and nobody has acknowledged it yet.`,
      "",
      oneLine(message.title, 200),
      body,
      `Open it to acknowledge: ${message.url}`,
      "",
      "You get this because the push to your phone was not acknowledged. Change when and how",
      "Pagewell reaches you under On call settings.",
    ].join("\n"),
  };
}

export function renderSms(message: FallbackMessage): string {
  return `Pagewell, ${oneLine(message.groupName, 40)}: ${oneLine(message.title, 100)}. Open to acknowledge: ${message.url}`;
}

export function renderVoice(message: FallbackMessage): string {
  const detail = message.body ? ` ${oneLine(message.body, 200)}.` : "";
  return `Pagewell page for ${oneLine(message.groupName, 40)}. ${oneLine(message.title, 100)}.${detail} Open Pagewell to acknowledge this page.`;
}

function awsConfig(settings: FallbackChannelSettings) {
  return {
    region: settings.region,
    ...(settings.credentials ? { credentials: settings.credentials } : {}),
  };
}

function emailProvider(settings: FallbackChannelSettings, from: string): FallbackProvider {
  const client = new SESv2Client(awsConfig(settings));
  return {
    channel: "email",
    async send(to, message) {
      const { subject, text } = renderEmail(message);
      const out = await client.send(
        new SendEmailCommand({
          FromEmailAddress: from,
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: { Subject: { Data: subject }, Body: { Text: { Data: text } } },
          },
        }),
      );
      return { messageId: out.MessageId ?? null };
    },
  };
}

function smsProvider(settings: FallbackChannelSettings, origination: string): SmsProvider {
  const client = new PinpointSMSVoiceV2Client(awsConfig(settings));
  const sendText: SmsProvider["sendText"] = async (to, text) => {
    const out = await client.send(
      new SendTextMessageCommand({
        DestinationPhoneNumber: to,
        OriginationIdentity: origination,
        MessageBody: text,
        MessageType: "TRANSACTIONAL",
      }),
    );
    return { messageId: out.MessageId ?? null };
  };
  return { channel: "sms", sendText, send: (to, message) => sendText(to, renderSms(message)) };
}

function voiceProvider(settings: FallbackChannelSettings, origination: string): FallbackProvider {
  const client = new PinpointSMSVoiceV2Client(awsConfig(settings));
  return {
    channel: "voice",
    async send(to, message) {
      const out = await client.send(
        new SendVoiceMessageCommand({
          DestinationPhoneNumber: to,
          OriginationIdentity: origination,
          MessageBody: renderVoice(message),
          MessageBodyTextType: "TEXT",
          VoiceId: "JOANNA",
        }),
      );
      return { messageId: out.MessageId ?? null };
    },
  };
}

/** The channels whose sender is configured. Nothing configured gives `{}`: today's behaviour. */
export function createFallbackChannels(settings: FallbackChannelSettings): FallbackChannels {
  const channels: FallbackChannels = {};
  if (settings.emailFrom) channels.email = emailProvider(settings, settings.emailFrom);
  if (settings.smsOrigination) channels.sms = smsProvider(settings, settings.smsOrigination);
  if (settings.voiceOrigination)
    channels.voice = voiceProvider(settings, settings.voiceOrigination);
  return channels;
}

let configured: FallbackChannels | undefined;

/** The channels this server is configured for, built once from the environment. */
export function fallbackChannels(): FallbackChannels {
  configured ??= createFallbackChannels({
    emailFrom: env.FALLBACK_EMAIL_FROM,
    smsOrigination: env.FALLBACK_SMS_ORIGINATION_IDENTITY,
    voiceOrigination: env.FALLBACK_VOICE_ORIGINATION_IDENTITY,
    region: env.FALLBACK_AWS_REGION,
    credentials:
      env.FALLBACK_AWS_ACCESS_KEY_ID && env.FALLBACK_AWS_SECRET_ACCESS_KEY
        ? {
            accessKeyId: env.FALLBACK_AWS_ACCESS_KEY_ID,
            secretAccessKey: env.FALLBACK_AWS_SECRET_ACCESS_KEY,
          }
        : undefined,
  });
  return configured;
}

export function channelAvailability(channels: FallbackChannels): Record<FallbackChannel, boolean> {
  return { email: !!channels.email, sms: !!channels.sms, voice: !!channels.voice };
}
