import React, { useEffect, useState } from "react";

const TikzRenderer = ({ tikzCode }) => {
  const [svgContent, setSvgContent] = useState(null);
  const [error, setError] = useState(null);
  const [svgUrl, setSvgUrl] = useState(null);

  useEffect(() => {
    if (!svgContent) {
      setSvgUrl(null);
      return;
    }
    const blob = new Blob([svgContent], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    setSvgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [svgContent]);

  if (!svgUrl) return null;
  
  useEffect(() => {
    const renderTikz = async () => {
      if (!tikzCode) return;

      try {
        const response = await fetch('https://react-tikz.onrender.com/render-tikz', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ tikzCode }),
        });

        if (!response.ok) {
          // Get the error message from the response
          const errorMessage = await response.text();
          // If it's a LaTeX error, format it for better readability
          if (errorMessage.includes('LaTeX compilation failed:')) {
            throw new Error(errorMessage.replace(/\\n/g, '\n'));
          } else {
            throw new Error(errorMessage || 'Failed to render TikZ');
          }
        }

        const svgData = await response.text();
        setSvgContent(svgData);
      } catch (error) {
        console.error('Error rendering TikZ:', error);
        if (error.message === "Failed to fetch") {
          setError("Could not connect to the rendering server. Please try later.");
        } else {
          setError(error.message);
        }
        setSvgContent(null);
      }
    };

    renderTikz();
  }, [tikzCode]);

  if (!tikzCode) return null;
  if (error) {
    return (
      <div className="p-4 text-red-600 bg-red-50 border border-red-200 rounded">
        {error}
      </div>
    );
  }
  if (!svgContent) {
    return (
      <div className="text-gray-600 p-4 border border-gray-200 rounded">
        Rendering TikZ diagram... (Make sure LaTeX and pdf2svg are installed on the server)
      </div>
    );
  }

  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgContent)}`;

  return (
    <div>
      <div
        style={{
          backgroundColor: "white",
          padding: "10px",
          borderRadius: "5px",
          boxShadow: "0 2px 4px rgba(0,0,0,0.1)"
        }}
      >
        <img
          src={svgUrl}
          alt="Rendered TikZ diagram"
          style={{ maxWidth: "100%", height: "auto", display: "block" }}
        />
      </div>
    </div>
  );
};

export default TikzRenderer;
