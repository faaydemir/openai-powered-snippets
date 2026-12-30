import { OpenAIApi, Configuration } from "openai";

/**
 * @type {Configuration}
 */
let configuration;

/**
 * @type {OpenAIApi}
 */
let openai;

const models = {
    GPT: "gpt-3.5-turbo",
    DAVINCI: "text-davinci-003"
};

const DEFAULT_GPT_TEMPERATURE = 0.7;
const DEFAULT_DAVINCI_TEMPERATURE = 0;

let model = models.GPT;

function resolveModel(options) {
    const customModel = typeof options?.model === "string" ? options.model.trim() : "";
    return customModel || model;
}

function resolveTemperature(options, defaultTemperature) {
    const rawTemp = options?.temperature;
    if (rawTemp === undefined || rawTemp === null || rawTemp === "" || typeof rawTemp === "boolean") {
        return defaultTemperature;
    }
    const parsed = Number(rawTemp);
    return Number.isFinite(parsed) ? parsed : defaultTemperature;
}

export class OpenAIAnswer {
    constructor(fullText) {
        this.code = fullText + "\n";
        this.fullText = fullText + "\n";
    }
}

let basePath;

function rebuildClient(apiKey) {
    configuration = new Configuration({ apiKey, basePath });
    openai = new OpenAIApi(configuration);
}

let currentApiKey;
export function setOpenAIApiKey(apiKey) {
    currentApiKey = apiKey;
    rebuildClient(apiKey);
}
export function setOpenAIBaseURL(url) {
    basePath = url || undefined;
    rebuildClient(currentApiKey);
}
export function setOpenAIModel(openAImodel) {
    model = openAImodel;
}


/**
 * @param  {String} prompt
 * @param  {{ model?: string, temperature?: number }} [options]
 * @returns {OpenAIAnswer} answer
 */
export async function askToOpenAIDavinci(prompt, options) {
    try {
        const response = await openai.createCompletion({
            model: models.DAVINCI,
            prompt: prompt,
            temperature: resolveTemperature(options, DEFAULT_DAVINCI_TEMPERATURE),
            max_tokens: 2048,
            top_p: 1.0,
            frequency_penalty: 0.0,
            presence_penalty: 0.0
        });
        return new OpenAIAnswer(response.data.choices[0].text);
    } catch (error) {
        console.error(error);
    }
}

/**
 * @param  {String} prompt
 * @param  {{ model?: string, temperature?: number }} [options]
 * @returns {OpenAIAnswer} answer
 */
export async function askToOpenAIGPT(prompt, options) {
    try {
        const response = await openai.createChatCompletion({
            model: resolveModel(options),
            messages: [
                { role: "user", content: prompt },
            ],
            temperature: resolveTemperature(options, DEFAULT_GPT_TEMPERATURE),
            max_tokens: 2048,
        });
        return new OpenAIAnswer(response.data.choices[0].message.content);
    } catch (error) {
        console.error(error);
    }
}

export default async function askToOpenAI(prompt, options) {
    if (resolveModel(options) === models.DAVINCI) {
        return await askToOpenAIDavinci(prompt, options);
    } else {
        return await askToOpenAIGPT(prompt, options);
    }
}