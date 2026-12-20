const express = require("express");
const cors = require('cors');
const util = require('util');  // Add this line at the top
const fs = require("fs").promises;
const exec = util.promisify(require('child_process').exec);
const { promisify } = require("util");
const execAsync = promisify(exec);
const path = require("path");
const os = require("os");
require('dotenv').config();
const OpenAI = require("openai");

const app = express();
const port = process.env.PORT || 5000;

// Middleware
// 1. Basic security headers (no helmet package needed)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.removeHeader('X-Powered-By');
  next();
});

// 2. Restrict CORS to your Cloudflare frontend (+ localhost for local dev)
const allowedOrigins = [
  'https://react-tikz.ashitaphulwani2.workers.dev',
  'http://localhost:3000',
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type'],
}));

// 3. Cap JSON payload size
app.use(express.json({ limit: '100kb' }));

// 4. Lightweight in-memory rate limiter for /generate-tikz (10 req/min per IP)
const aiRequests = new Map();
function aiLimiter(req, res, next) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip;
  const now = Date.now();
  const windowMs = 60 * 1000;
  const hits = (aiRequests.get(ip) || []).filter(t => now - t < windowMs);
  if (hits.length >= 10) {
    return res.status(429).json({ error: 'Too many requests, please wait a minute.' });
  }
  hits.push(now);
  aiRequests.set(ip, hits);
  next();
}

async function createTempFile(content, extension) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tikz-'));
  const fileName = path.join(tmpDir, `diagram.${extension}`);
  await fs.writeFile(fileName, content);
  return { fileName, tmpDir };
}

async function cleanupFiles(tmpDir) {
  try {
    await fs.rm(tmpDir, { recursive: true, force: true });
  } catch (error) {
    console.error('Error cleaning up:', error);
  }
}

const tikzTemplate = (tikzCode) => `\\documentclass[crop,tikz]{standalone}
\\usepackage{tikz}
\\usepackage{tikz-cd}
\\usepackage{amsmath}
\\usepackage{amssymb}
\\usetikzlibrary{arrows,shapes,positioning,calc,math}
\\begin{document}
\\begin{tikzpicture}
${tikzCode}
\\end{tikzpicture}
\\end{document}
`;

app.post('/render-tikz', async (req, res) => {
    const { tikzCode } = req.body;
    const tmpDir = path.join(__dirname, 'tmp');
    const timestamp = Date.now();
    const texFile = path.join(tmpDir, `diagram-${timestamp}.tex`);
    
    try {
        // Ensure tmp directory exists
        await fs.mkdir(tmpDir, { recursive: true });
        
        // Write the TEX file
        await fs.writeFile(texFile, tikzCode, 'utf8');
        
        // Run pdflatex
        const { stdout, stderr } = await exec(
            `pdflatex -interaction=nonstopmode -halt-on-error -output-directory="${tmpDir}" "${texFile}"`,
            { cwd: tmpDir }
        );

        // Get the PDF file path
        const pdfFile = texFile.replace('.tex', '.pdf');
        
        // Convert PDF to SVG
        const svgFile = texFile.replace('.tex', '.svg');
        await exec(`pdf2svg "${pdfFile}" "${svgFile}"`);
        
        // Read the SVG file
        const svgContent = await fs.readFile(svgFile, 'utf8');
        
        // Clean up temporary files
        await Promise.all([
            fs.unlink(texFile),
            fs.unlink(pdfFile),
            fs.unlink(svgFile),
            fs.unlink(texFile.replace('.tex', '.aux')),
            fs.unlink(texFile.replace('.tex', '.log'))
        ].map(p => p.catch(() => {})));  // Ignore errors in cleanup

        res.send(svgContent);
        
    } catch (error) {
        console.error('Error processing TikZ:', error);
        res.status(500).send(`Error processing TikZ: ${error.message}`);
    }
});

// Validate Groq API key
const apiKey = process.env.GROQ_API_KEY;
if (!apiKey || !apiKey.startsWith('gsk_')) {
  console.error('Invalid or missing GROQ_API_KEY. Please set it in Render Environment.');
  process.exit(1);
}

// Initialize Groq via OpenAI-compatible SDK
const openai = new OpenAI({
  apiKey: apiKey,
  baseURL: "https://api.groq.com/openai/v1",
});

// Generate TikZ code using OpenAI
app.post('/generate-tikz', aiLimiter, async (req, res) => {
    try {
        const { prompt } = req.body;
        
        if (!prompt) {
            return res.status(400).json({ error: 'No prompt provided' });
        }

        // Call OpenAI API
        const completion = await openai.chat.completions.create({
            model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
            max_tokens: 2000,
            messages: [
                { 
                    role: "system", 
                    content: `You are a LaTeX TikZ expert. Generate a clean, standalone flowchart document using the tikz library (positioning, shapes.geometric, arrows.meta).

STRICT LAYOUT RULES:
1. Return ONLY raw LaTeX code starting with \\documentclass and ending with \\end{document}. No markdown fences, no explanations.
2. Use generous vertical and horizontal spacing:
   - node distance=1.8cm and 2.5cm
   - minimum width=3.2cm, minimum height=1cm, text width=3cm, align=center
3. Node styles:
   - startstop: rectangle, rounded corners, draw, fill=gray!10
   - process: rectangle, draw, fill=blue!5
   - decision: diamond, aspect=2, draw, fill=yellow!10
4. Place EVERY distinct step (including End/Stop) in its OWN separate node with a unique name. Never combine two actions in one box.
5. Use straight orthogonal arrows with [{Stealth}-] or [-{Stealth}].
6. For loop-back arrows (going upward to an earlier node), ALWAYS route them around the OUTSIDE left side using an explicit coordinate offset—for example:
   \\draw[arrow] (error.west) -- ++(-1.5,0) |- (login.west);
   NEVER draw an arrow directly through another node.
7. Label decision branches clearly with "Yes" and "No" using mid-path nodes with fill=white or positioned above/right so text never touches a line.
8. Include: \\usepackage[margin=1cm]{geometry}, \\usepackage{tikz}, \\usetikzlibrary{shapes.geometric, arrows.meta, positioning}.
      
Template:
\\documentclass{article}
\\usepackage[utf8]{inputenc}
\\usepackage{tikz}
\\usetikzlibrary{shapes.geometric, arrows, positioning, calc}
\\begin{document}
\\pagestyle{empty}

% Define styles for flowchart elements
\\tikzstyle{startstop} = [rectangle, rounded corners, minimum width=3cm, minimum height=1cm, text centered, draw=black, fill=gray!10]
\\tikzstyle{process} = [rectangle, minimum width=3cm, minimum height=1cm, text centered, draw=black]
\\tikzstyle{decision} = [diamond, aspect=2, minimum width=3cm, minimum height=1cm, text centered, draw=black]
\\tikzstyle{arrow} = [thick,->,>=stealth]

\\begin{tikzpicture}[node distance=2cm, auto]
% Your flowchart here
\\end{tikzpicture}
\\end{document}` 
                },
                { 
                    role: "user", 
                    content: `Create a TikZ flowchart for: ${prompt}` 
                }
            ],
            temperature: 0.7,
        });

        // Extract TikZ code from response
        const tikzCode = completion.choices[0].message.content.trim();
        console.log('Generated TikZ code:', tikzCode);
        
        // Verify the response contains required LaTeX elements
        if (!tikzCode.includes('\\documentclass') || !tikzCode.includes('\\begin{tikzpicture}')) {
            throw new Error('Invalid TikZ code generated');
        }
        
        res.json({ tikzCode });
        
    } catch (error) {
        console.error('Error generating TikZ code:', error);
        res.status(500).json({ error: 'Failed to generate TikZ code' });
    }
});

// Generate PDF from TikZ code
app.post('/generate-pdf', async (req, res) => {
  const { tikzCode } = req.body;
  if (!tikzCode) {
    return res.status(400).json({ error: 'No TikZ code provided' });
  }

  const tempDir = path.join(__dirname, 'temp');
  const tempFilePath = path.join(tempDir, `flowchart_${Date.now()}`);

  try {
    await fs.mkdir(tempDir, { recursive: true });

    await fs.writeFile(`${tempFilePath}.tex`, tikzCode, 'utf8');

    // Compile LaTeX to PDF
    await exec(
      `pdflatex -interaction=nonstopmode -output-directory "${tempDir}" "${tempFilePath}.tex"`
    );

    // Read and send the PDF
    const pdfBuffer = await fs.readFile(`${tempFilePath}.pdf`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename=flowchart.pdf');
    res.send(pdfBuffer);
  } catch (error) {
    console.error('Error generating PDF:', error);
    res.status(500).json({ error: 'Failed to generate PDF' });
  } finally {
    // Clean up temporary files
    await Promise.all(
      ['.tex', '.pdf', '.aux', '.log'].map(ext =>
        fs.rm(`${tempFilePath}${ext}`, { force: true }).catch(() => {})
      )
    );
  }
});

// Start server
app.listen(port, () => {
    console.log(`Server is running on port ${port}`);
});
