// Speech to text for the message box, with Apple's recognizer kept on this Mac.

#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>

// What is reported: all the words so far, a problem to show, or the end.
typedef NS_ENUM(int, Kind) { Words = 0, Problem = 1, Ended = 2 };
typedef void (*Report)(int kind, const char *text);

static Report report;
static int run;  // rises on every start and end, so late callbacks are ignored
static BOOL stopping;
static AVAudioEngine *engine;
static dispatch_source_t clip;
static SFSpeechRecognizer *recognizer;
static SFSpeechRecognitionTask *task;
static NSArray<NSString *> *names;
static NSString *kept, *heard;  // words from finished stretches, and everything shown
static NSString *last;          // the stretch just finished, which can be reported twice

// The audio thread adds sound while the main thread may be swapping the request.
@interface Sink : NSObject
@property(atomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@end
@implementation Sink
@end
static Sink *sink;

static void release_audio(void) {
    if (engine) {
        [engine.inputNode removeTapOnBus:0];
        [engine stop];
        engine = nil;
    }
    if (clip) {
        dispatch_source_cancel(clip);
        clip = nil;
    }
}

static void drop(void) {
    run++;
    release_audio();
    [task cancel];
    task = nil;
    sink.request = nil;
}

static void finish(NSString *problem) {
    drop();
    if (problem) report(Problem, problem.UTF8String);
    report(Ended, "");
}

static NSString *bare(NSString *text) {
    NSCharacterSet *other = NSCharacterSet.alphanumericCharacterSet.invertedSet;
    return [[text.lowercaseString componentsSeparatedByCharactersInSet:other] componentsJoinedByString:@""];
}

// After a pause the recognizer may start its text over; earlier words are put back in front.
static NSString *joined(NSString *now) {
    if (!kept.length || [bare(now) hasPrefix:bare(kept)]) return now;
    if (!now.length) return kept;
    return [NSString stringWithFormat:@"%@ %@", kept, now];
}

static void hear(void) {
    SFSpeechAudioBufferRecognitionRequest *request = [SFSpeechAudioBufferRecognitionRequest new];
    request.requiresOnDeviceRecognition = YES;
    request.shouldReportPartialResults = YES;
    request.taskHint = SFSpeechRecognitionTaskHintDictation;
    request.contextualStrings = names;
    if ([request respondsToSelector:@selector(setAddsPunctuation:)]) [request setValue:@YES forKey:@"addsPunctuation"];
    sink.request = request;

    int mine = run;
    NSDate *began = NSDate.date;
    task = [recognizer recognitionTaskWithRequest:request resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        if (mine != run || sink.request != request) return;
        if (result) {
            NSString *now = result.bestTranscription.formattedString;
            // Metadata marks the end of a stretch of speech.
            BOOL over = result.isFinal;
            if ([result respondsToSelector:@selector(speechRecognitionMetadata)])
                over = over || [result valueForKey:@"speechRecognitionMetadata"] != nil;
            if (!(over && [now isEqualToString:last])) {
                heard = joined(now);
                report(Words, heard.UTF8String);
            }
            last = over ? now : nil;
            if (over) kept = heard;
        }
        if (!error && !result.isFinal) return;
        if (stopping) return finish(nil);
        // Silence can end a task on its own; keep listening unless it fails straight away.
        BOOL silence = [error.domain isEqualToString:@"kAFAssistantErrorDomain"] && error.code == 1110;
        if (error && !silence && -began.timeIntervalSinceNow < 1)
            return finish([NSString stringWithFormat:@"Speech recognition failed: %@", error.localizedDescription]);
        kept = heard;
        hear();
    }];
}

// Plays a recorded file in place of the microphone, at its own pace, to check recognition.
static void play(NSString *path) {
    NSError *error = nil;
    AVAudioFile *file = [[AVAudioFile alloc] initForReading:[NSURL fileURLWithPath:path] error:&error];
    if (!file) return finish([NSString stringWithFormat:@"Could not read the clip: %@", error.localizedDescription]);
    AVAudioFrameCount size = (AVAudioFrameCount)(file.processingFormat.sampleRate / 10);
    clip = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(clip, DISPATCH_TIME_NOW, NSEC_PER_SEC / 10, NSEC_PER_MSEC);
    dispatch_source_set_event_handler(clip, ^{
        AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:file.processingFormat frameCapacity:size];
        if (file.framePosition < file.length && [file readIntoBuffer:buffer error:nil])
            [sink.request appendAudioPCMBuffer:buffer];
    });
    dispatch_resume(clip);
}

static void record(void) {
    engine = [AVAudioEngine new];
    AVAudioInputNode *input = engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (!format.sampleRate || !format.channelCount) return finish(@"No microphone was found.");
    [input installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *__unused when) {
        [sink.request appendAudioPCMBuffer:buffer];
    }];
    NSError *error = nil;
    if (![engine startAndReturnError:&error])
        finish([NSString stringWithFormat:@"The microphone did not start: %@", error.localizedDescription]);
}

static void begin(NSString *clipPath) {
    NSString *language = NSLocale.preferredLanguages.firstObject ?: @"en-US";
    recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:language]];
    BOOL local = NO;
    if (@available(macOS 10.15, *)) local = recognizer.supportsOnDeviceRecognition;
    if (!local) {
        NSString *name = [NSLocale.currentLocale localizedStringForLocaleIdentifier:language] ?: language;
        return finish([NSString stringWithFormat:@"This Mac cannot turn %@ speech into text by itself, and Gyoza does not send audio out. "
                       "Turning on Dictation in System Settings > Keyboard may download the language.", name]);
    }
    if (!recognizer.isAvailable) return finish(@"Speech recognition is not available. Turn on Dictation in System Settings > Keyboard.");
    hear();
    if (clipPath) play(clipPath); else record();
}

static NSString *refused(NSString *what) {
    return [NSString stringWithFormat:@"Gyoza may not use %@. Turn it on in System Settings > Privacy & Security > %@, then try again.",
            what.lowercaseString, what];
}

// Asks for speech recognition and then the microphone. macOS shows each question only once.
static void allow(int mine, NSString *clipPath) {
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus speech) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (mine != run) return;
            if (speech != SFSpeechRecognizerAuthorizationStatusAuthorized) return finish(refused(@"Speech Recognition"));
            if (clipPath) return begin(clipPath);
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (mine != run) return;
                    if (!granted) return finish(refused(@"Microphone"));
                    begin(nil);
                });
            }];
        });
    }];
}

void gyoza_voice_start(const char *words, Report to) {
    NSString *list = @(words);
    dispatch_async(dispatch_get_main_queue(), ^{
        drop();
        report = to;
        stopping = NO;
        kept = heard = @"";
        last = nil;
        names = [list componentsSeparatedByString:@"\n"];
        if (!sink) sink = [Sink new];
        if (!NSClassFromString(@"SFSpeechRecognizer")) return finish(@"Voice input needs macOS 10.15 or newer.");
        // Asking without these lines in Info.plist would end the app.
        if (![NSBundle.mainBundle objectForInfoDictionaryKey:@"NSSpeechRecognitionUsageDescription"])
            return finish(@"Voice input works in the built app.");
        allow(run, NSProcessInfo.processInfo.environment[@"GYOZA_VOICE_CLIP"]);
    });
}

// Stops the microphone and waits for the last words.
void gyoza_voice_stop(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!report || stopping) return;
        stopping = YES;
        if (!task) return finish(nil);
        release_audio();
        [sink.request endAudio];
        int mine = run;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (mine == run) finish(nil);
        });
    });
}
