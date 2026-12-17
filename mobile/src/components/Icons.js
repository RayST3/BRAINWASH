import Svg, { Circle, Path, Polygon, Polyline, Rect } from "react-native-svg";

export default function Icon({ name, size = 20, color = "#A1A1AA", filled = false }) {
  const stroke = color;
  const checkStrokeWidth = filled && name === "check" ? 2.1 : 1.5;

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {name === "home" && (
        <Path
          d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-4v-5.5h-5v5.5h-4A1.5 1.5 0 0 1 4 19v-8.5Z"
          stroke={stroke}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {name === "chat" && (
        <Path
          d="M4.5 11.5a7.5 7.5 0 1 1 3.3 6.2L4 19l1.3-3.6A7.4 7.4 0 0 1 4.5 11.5Z"
          stroke={stroke}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {name === "plus" && (
        <>
          <Path d="M12 5v14" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M5 12h14" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
        </>
      )}
      {name === "library" && (
        <>
          <Path d="M4.5 5.5v13" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M9.5 5.5v13" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path
            d="M14.5 6.5 19.5 18"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {name === "user" && (
        <>
          <Circle cx="12" cy="8.5" r="3.25" stroke={stroke} strokeWidth={1.5} />
          <Path
            d="M5.5 19.5a6.5 6.5 0 0 1 13 0"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        </>
      )}
      {name === "check" && (
        <Polyline
          points="4.5 12.5 9.5 17.5 19.5 7"
          stroke={stroke}
          strokeWidth={checkStrokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {name === "comment" && (
        <Path
          d="M5 6.5h14a1.5 1.5 0 0 1 1.5 1.5v7.5A1.5 1.5 0 0 1 19 17h-7.5L7 20v-3H5a1.5 1.5 0 0 1-1.5-1.5V8A1.5 1.5 0 0 1 5 6.5Z"
          stroke={stroke}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {name === "volume" && (
        <>
          <Path
            d="M11 6 6.5 9.5H4v5h2.5L11 18V6Z"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path d="M15 9.5a4 4 0 0 1 0 5" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M18 7a7.5 7.5 0 0 1 0 10" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
        </>
      )}
      {name === "mute" && (
        <>
          <Path
            d="M11 6 6.5 9.5H4v5h2.5L11 18V6Z"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path d="M16 9.5 20.5 14" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M20.5 9.5 16 14" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
        </>
      )}
      {name === "doc" && (
        <>
          <Rect x="5.5" y="4" width="13" height="16" rx="2" stroke={stroke} strokeWidth={1.5} />
          <Path d="M9 9h6" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M9 12.5h6" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M9 16h4" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
        </>
      )}
      {name === "share" && (
        <>
          <Path
            d="M12 4.5v10"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
          <Path
            d="M8.5 8 12 4.5 15.5 8"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M5.5 14v4a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-4"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {name === "play" && (
        <Polygon
          points="7.5 5 18.5 12 7.5 19"
          stroke={stroke}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill={filled ? stroke : "none"}
        />
      )}
      {name === "back" && (
        <Path
          d="M14.5 6 8.5 12l6 6"
          stroke={stroke}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {name === "send" && (
        <>
          <Path
            d="M20 4 10.5 13.5"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
          <Path
            d="M20 4 13.5 20l-3-6.5L4 10.5 20 4Z"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {name === "trash" && (
        <>
          <Path d="M4.5 7h15" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
          <Path d="M7.5 7v11.5a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5V7" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" />
        </>
      )}
      {name === "refresh" && (
        <>
          <Path
            d="M19.5 12a7.5 7.5 0 1 1-2-5.1"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
          <Path
            d="M19.5 4.5V8h-3.5"
            stroke={stroke}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </Svg>
  );
}
