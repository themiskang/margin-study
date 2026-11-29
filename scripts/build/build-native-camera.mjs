import {readFileSync,writeFileSync,mkdirSync,existsSync} from "node:fs";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {runCodesign,runSwiftc} from "./swift-env.mjs";

if (process.platform !== "darwin") process.exit(0);
const root=fileURLToPath(new URL("../../",import.meta.url)),source=join(root,"native/src/CameraPicker.swift");
const app=join(root,"native/MarginStudy Camera.app"),contents=join(app,"Contents"),executable=join(contents,"MacOS/MarginStudyCamera");
const hash=createHash("sha256").update(readFileSync(source)).update(process.arch+"camera-host-v2").digest("hex"),stamp=join(contents,"Resources/source-hash.txt");
if(existsSync(stamp)&&existsSync(executable)&&readFileSync(stamp,"utf8").trim()===hash)process.exit(0);
mkdirSync(join(contents,"MacOS"),{recursive:true});mkdirSync(join(contents,"Resources"),{recursive:true});
writeFileSync(join(contents,"Info.plist"),`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.marginstudy.camera-picker</string><key>CFBundleName</key><string>MarginStudy Camera</string><key>CFBundleExecutable</key><string>MarginStudyCamera</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>13.0</string><key>LSUIElement</key><true/><key>NSHighResolutionCapable</key><true/><key>NSCameraUsageDescription</key><string>Preview the camera and insert only the photo you explicitly confirm as a PDF page. No microphone or background recording is used.</string></dict></plist>`);
runSwiftc(["-parse-as-library","-swift-version","5","-O","-target",`${process.arch==="arm64"?"arm64":"x86_64"}-apple-macosx13.0`,source,"-o",executable],{label:"build-native-camera"});
writeFileSync(stamp,hash+"\n");runCodesign(["--force","--sign","-",app],{label:"codesign-native-camera"});
console.log("Built native AVFoundation camera host (macOS 13+; "+process.arch+")");
